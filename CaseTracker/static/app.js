'use strict';
/* DF Case Tracker — front end (vanilla JS, no external dependencies, works offline). */

// ============================================================================ utils
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const clone = (o) => JSON.parse(JSON.stringify(o));
const PRIO_W = { critical: 100, high: 60, medium: 30, low: 10 };
const PRIO_ORDER = { critical: 0, high: 1, medium: 2, low: 3 };

const S = {
  meta: null, settings: null, cases: [], archive: [],
  current: null, log: [], route: { name: 'dashboard' },
  list: { q: '', prio: '', stage: '', sort: 'score', dir: 1 },
  board: { prio: '' }, logFilter: 'all', archiveQ: '', showAllTasks: false, showDone: false,
  modal: null,
};

// The desktop app passes a per-launch token in the URL; every API call must carry it.
const TOKEN = new URLSearchParams(location.search).get('t') || '';
async function api(method, url, body) {
  const r = await fetch('/api/' + url, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-CaseTracker': '1', 'X-CaseTracker-Token': TOKEN },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const ct = r.headers.get('content-type') || '';
  const data = ct.includes('json') ? await r.json() : await r.text();
  if (!r.ok) throw new Error((data && data.error) || r.statusText);
  return data;
}

function toast(msg, err = false) {
  const el = document.createElement('div');
  el.className = 'toast' + (err ? ' err' : '');
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), err ? 5000 : 2400);
}

// ---------------------------------------------------------------------------- dates
function parseD(iso) {
  if (!iso) return null;
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return y ? new Date(y, m - 1, d) : null;
}
function todayD() { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()); }
function isoDay(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
function daysUntil(iso) { const d = parseD(iso); return d ? Math.round((d - todayD()) / 86400000) : null; }
function fmtDate(iso, withYear) {
  const d = parseD(iso); if (!d) return '';
  const o = { month: 'short', day: 'numeric' };
  if (withYear || d.getFullYear() !== new Date().getFullYear()) o.year = 'numeric';
  return d.toLocaleDateString(undefined, o);
}
function rel(n) {
  if (n === null) return '';
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n === -1) return 'yesterday';
  return n > 0 ? `in ${n}d` : `${-n}d ago`;
}
function dueClass(n, warn = 7) { if (n === null) return ''; if (n < 0 || n <= 2) return 'bad'; if (n <= warn) return 'warn'; return 'ok'; }
function fmtTs(ts) { const d = new Date(ts); return isNaN(d) ? ts : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); }

// ---------------------------------------------------------------------------- domain helpers
const stageLabel = (k) => (S.meta.stages.find((s) => s.key === k) || {}).label || ({ released: 'Released', done: 'Complete' }[k]) || k;
const stageIdx = (k) => S.meta.stages.findIndex((s) => s.key === k);
const prioLabel = (k) => (S.meta.priorities.find((p) => p.key === k) || {}).label || k;
const caseTitle = (c) => c.title || c.localCaseNo || c.agencyCaseNo || 'Untitled case';
// Case numbers lead everywhere (examiners track by number); the name/description follows.
const leadNo = (c) => (S.settings && S.settings.leadNumber === 'agency' ? (c.agencyCaseNo || c.localCaseNo) : (c.localCaseNo || c.agencyCaseNo)) || '';
const caseName = (c) => c.title || c.offense || (leadNo(c) ? '' : 'Untitled case');
const caseText = (c) => [leadNo(c), caseName(c)].filter(Boolean).join(' · ');
const radarMode = () => (localStorage.getItem('radarMode') === 'flat' ? 'flat' : 'sphere');
function caseLabel(c, cls = '') {
  const n = leadNo(c), t = caseName(c);
  return `<span class="clabel ${cls}">${n ? `<span class="cno">${esc(n)}</span>` : ''}${t ? `<span class="cname">${esc(t)}</span>` : ''}</span>`;
}
/** Secondary line: the other case number, agency and agent. */
function caseSub(c) {
  if (c._damaged) return `<span class="bad-t">Can't be read. Restore this case from a backup (Settings → Backups).</span>`;
  const lead = leadNo(c), bits = [];
  if (c.agency || (c.agencyCaseNo && c.agencyCaseNo !== lead)) bits.push(`${esc(c.agency || 'Agency')}${c.agencyCaseNo && c.agencyCaseNo !== lead ? ` <span class="mono">${esc(c.agencyCaseNo)}</span>` : ''}`);
  if (c.localCaseNo && c.localCaseNo !== lead) bits.push(`Local <span class="mono">${esc(c.localCaseNo)}</span>`);
  if (c.caseAgent) bits.push(esc(c.caseAgent));
  return bits.join('<span class="faint"> · </span>');
}
// Work is tracked per DEVICE. Each device moves through the stages on its own timeline; completing a
// stage is a milestone (date/time + details) that writes one line to the case log. The case itself only
// has a derived status: Not started -> In progress (any device started) -> Complete (all released).
const STAGE_NEXT = {
  intake:      { btn: 'Start work',        todo: (n) => `Start ${n}`,               short: 'Start work', verb: 'Work started' },
  acquisition: { btn: 'Mark imaged',       todo: (n) => `Image ${n}`,               short: 'Image', verb: 'Imaged' },
  processing:  { btn: 'Mark processed',    todo: (n) => `Process ${n}`,             short: 'Process', verb: 'Processed' },
  analysis:    { btn: 'Mark analyzed',     todo: (n) => `Analyze ${n}`,             short: 'Analyze', verb: 'Analyzed' },
  reporting:   { btn: 'Data provided',     todo: (n) => `Report / provide data — ${n}`, short: 'Report / provide data', verb: 'Report / data provided' },
  return:      { btn: 'Returned / booked', todo: (n) => `Return or book in ${n}`,   short: 'Return or book in', verb: 'Returned / booked in' },
};
const devName = (d) => (d.item ? 'Item ' + d.item : d.type || 'Device');
const devDesc = (d) => [d.item ? d.type : '', d.makeModel].filter(Boolean).join(' · ');
const devPrio = (c, d) => d.priority || c.priority;
const isMobile = (type) => !type || /phone|mobile|cell|tablet|ipad|watch|wear/i.test(type);
const isEncrypted = (e) => /^(encrypted|partially)/i.test(e || '');
const encText = (d) => (isEncrypted(d.encryption) || d.encryption === 'Not encrypted' ? [d.encryption, isEncrypted(d.encryption) ? d.encType : ''].filter(Boolean).join(' — ') : '');
const devStage = (d) => (d.stage === 'released' || STAGE_NEXT[d.stage] ? d.stage : 'intake');
const devReleased = (d) => devStage(d) === 'released';
const devActive = (d) => !d.notRequested && !devReleased(d);
const devStageLabel = (d) => (d.notRequested ? 'Not requested' : stageLabel(devStage(d)));
const nextStageKey = (k) => (S.meta.stages[stageIdx(k) + 1] || { key: 'released' }).key;
const activeDevs = (c) => (c.devices || []).filter(devActive);
const vStage = (c) => (c.stage === 'done' ? 'return' : stageIdx(c.stage) >= 0 ? c.stage : 'intake'); // where the case sits on the galaxy/radar
function caseStatus(c) {
  if (c.stage === 'done') return ['Complete', 'ok'];
  if (!c.stage || c.stage === 'intake') return ['Not started', ''];
  return ['In progress', 'accent'];
}
const devStCls = (d) => 'st-' + (d.notRequested ? 'nr' : devStage(d));
const devStPill = (d) => `<span class="pill stp ${devStCls(d)}">${esc(devStageLabel(d))}</span>`;
// six little segments: done / current / to come
function devPipe(d) {
  const i = devReleased(d) ? 99 : stageIdx(devStage(d));
  return `<span class="dpipe ${devStCls(d)}">${S.meta.stages.map((st, k) => `<i class="${k < i ? 'done' : k === i ? 'cur' : ''}" title="${esc(st.label)}"></i>`).join('')}</span>`;
}
// a tool record is {name, version, maker, kind}; older cases may still hold plain text
const toolText = (t) => (!t ? '' : typeof t === 'string' ? t : [t.name, t.version].filter(Boolean).join(' ') + (t.maker ? ` (${t.maker})` : ''));
const hashesText = (hs) => (hs || []).map((h) => `${h.algo ? h.algo + ' ' : ''}${h.value}`).join(' · ');
function msText(m, d) {
  const x = []; let h;
  const tools = (m.tools || []).map(toolText).join(', ') || m.tool || '';
  switch (m.stage) {
    case 'intake': h = 'Work started'; break;
    case 'acquisition': {
      h = 'Imaged';
      const imgs = d ? (d.images || []).filter((im) => (m.images || []).includes(im.id)) : [];
      if (imgs.length) x.push(imgs.map((im) => [imgName(im), toolText(im.tool), im.method, im.format].filter(Boolean).join(' · ')).join('; '));
      else x.push(m.tool, m.acq, m.hash ? 'hash ' + m.hash : '');
      break;
    }
    case 'processing': h = 'Processed'; x.push(tools); break;
    case 'analysis': h = 'Analyzed'; x.push(tools); break;
    case 'reporting': h = 'Report / data provided' + (m.to ? ' to ' + m.to : ''); break;
    case 'return': h = m.method === 'booked' ? 'Booked into property' + (m.to ? ` (${m.to})` : '') : 'Returned' + (m.to ? ' to ' + m.to : ''); break;
    default: h = 'Moved to ' + stageLabel(m.to);
  }
  const ex = x.filter(Boolean);
  return h + (ex.length ? ' — ' + ex.join(', ') : '') + (m.note ? '. ' + m.note : '');
}
const fmtAt = (at) => { const d = new Date(at); return isNaN(d) ? (at || '').replace('T', ' ') : d.toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }); };
// optional per-device notes / to-dos ("get passcode from detective")
const caseOpenTasks = (c) => (c.tasks || []).filter((t) => !t.done);
const devTasks = (d) => d.tasks || [];
const devOpenTasks = (d) => devTasks(d).filter((t) => !t.done).map((t) => ({ ...t, _dev: d.id }));
const openTasks = (c) => [...caseOpenTasks(c), ...(c.devices || []).filter((d) => !d.notRequested).flatMap(devOpenTasks)];
const findDev = (c, id) => (c.devices || []).find((d) => d.id === id);
// little "Item 7 · SanDisk" chip
function devChip(c, devId, cls = '') {
  const d = findDev(c, devId); if (!d) return '';
  return `<span class="dev-chip ${cls} ${d.bench ? 'bench' : ''}" style="--pc:var(--p-${devPrio(c, d)})">${d.bench ? '<b>⚡</b>' : ''}${esc(devName(d))}${devDesc(d) ? `<span>${esc(devDesc(d))}</span>` : ''}</span>`;
}
// every tool / write blocker used on a device, as text (images, history entries, and older free-text lists)
function devToolTexts(d) {
  const out = [...(d.tools || [])];
  (d.images || []).forEach((im) => out.push(toolText(im.tool), toolText(im.writeBlocker)));
  (d.milestones || []).forEach((m) => out.push(...(m.tools || []).map(toolText), m.tool || ''));
  const seen = new Set();
  return out.filter((t) => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()));
}
const isArchived = (c) => c && c._where === 'archive';

function sortTasks(tasks) {
  return [...tasks].sort((a, b) => {
    if (!!a.flag !== !!b.flag) return a.flag ? -1 : 1;
    const da = a.due || '9999', db = b.due || '9999';
    if (da !== db) return da < db ? -1 : 1;
    return 0;
  });
}
// the device work queue: one entry per device still being worked, ordered
// overdue -> on my bench -> soonest due -> already started -> priority -> case urgency
function devQItem(c, d, u) {
  const ds = [daysUntil(d.due), ...devOpenTasks(d).map((t) => daysUntil(t.due))].filter((x) => x !== null);
  return { c, d, due: ds.length ? Math.min(...ds) : null, bench: !!d.bench, started: devStage(d) !== 'intake', p: PRIO_W[devPrio(c, d)] ?? 30, u };
}
function cmpQ(a, b) {
  const oa = a.due !== null && a.due < 0, ob = b.due !== null && b.due < 0;
  if (oa !== ob) return oa ? -1 : 1;
  if (a.bench !== b.bench) return a.bench ? -1 : 1;
  const da = a.due ?? 9999, db = b.due ?? 9999;
  if (da !== db) return da - db;
  if (a.started !== b.started) return a.started ? -1 : 1;
  if (a.p !== b.p) return b.p - a.p;
  return b.u - a.u || String(a.d.item || '').localeCompare(String(b.d.item || ''), undefined, { numeric: true });
}
function caseQueue(c) { const u = urgency(c).score; return activeDevs(c).map((d) => devQItem(c, d, u)).sort(cmpQ); }
function deviceQueue() { return S.cases.filter((c) => !c.onHold).flatMap(caseQueue).sort(cmpQ); }
function nextStep(c) { const q = activeDevs(c).map((d) => devQItem(c, d, 0)).sort(cmpQ)[0]; return q ? { ...q, text: STAGE_NEXT[devStage(q.d)].todo(devName(q.d)) } : null; }
const nextTask = (c) => nextStep(c);

function urgency(c) {
  const why = [];
  let s = PRIO_W[c.priority] ?? 30;
  const dd = daysUntil(c.dueDate);
  if (dd !== null) {
    if (dd < 0) { s += 80 + Math.min(-dd, 30); why.push(['bad', `Overdue ${-dd}d`]); }
    else if (dd <= 3) { s += 50; why.push(['bad', dd === 0 ? 'Due today' : `Due ${rel(dd)}`]); }
    else if (dd <= 7) { s += 30; why.push(['warn', `Due ${rel(dd)}`]); }
    else if (dd <= 14) { s += 15; why.push(['', `Due ${rel(dd)}`]); }
  }
  const cd = daysUntil(c.courtDate);
  if (cd !== null && cd >= 0 && cd <= 21) { s += cd <= 7 ? 45 : 25; why.push([cd <= 7 ? 'bad' : 'warn', `Court ${rel(cd)}`]); }
  const od = openTasks(c).filter((t) => t.due && daysUntil(t.due) < 0).length;
  if (od) { s += 15 * od; why.push(['bad', `${od} overdue to-do${od > 1 ? 's' : ''}`]); }
  const bench = (c.devices || []).filter((d) => d.bench).length;
  if (bench) { s += 25; why.push(['accent', `⚡ ${bench} device${bench > 1 ? 's' : ''} on bench`]); }
  const devDue = activeDevs(c).map((d) => daysUntil(d.due)).filter((x) => x !== null);
  const devOver = devDue.filter((x) => x < 0).length, devSoon = devDue.filter((x) => x >= 0 && x <= 3).length;
  if (devOver) { s += 20 * devOver; why.push(['bad', `${devOver} device${devOver > 1 ? 's' : ''} overdue`]); }
  else if (devSoon) { s += 15; why.push(['warn', `${devSoon} device${devSoon > 1 ? 's' : ''} due soon`]); }
  if (c.onHold) { s -= 40; why.push(['warn', 'On hold' + (c.holdReason ? ': ' + c.holdReason : '')]); }
  if (c.pinned) { s += 500; why.unshift(['accent', '📌 Pinned']); }
  return { score: s, why };
}

// ---------------------------------------------------------------------------- icons
const ICONS = {
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  dash: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
  board: '<rect x="3" y="4" width="5" height="16" rx="1.5"/><rect x="10" y="4" width="5" height="11" rx="1.5"/><rect x="17" y="4" width="4" height="7" rx="1.5"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>',
  archive: '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8M10 12h4"/>',
  settings: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
  phone: '<rect x="7" y="2" width="10" height="20" rx="2.5"/><path d="M11 18h2"/>',
  tablet: '<rect x="4" y="2" width="16" height="20" rx="2.5"/><path d="M11 18h2"/>',
  laptop: '<rect x="4" y="4" width="16" height="11" rx="1.5"/><path d="M2 19h20"/>',
  desktop: '<rect x="3" y="3" width="18" height="13" rx="1.5"/><path d="M8 21h8M12 16v5"/>',
  drive: '<rect x="3" y="7" width="18" height="10" rx="2"/><path d="M7 12h.01M11 12h.01"/>',
  usb: '<path d="M8 10V4h8v6"/><rect x="6" y="10" width="12" height="11" rx="2"/><path d="M10 6h.01M14 6h.01"/>',
  cloud: '<path d="M7 18a4.5 4.5 0 0 1-.5-9 6 6 0 0 1 11.5 1.5A3.75 3.75 0 0 1 17.5 18z"/>',
  watch: '<rect x="6" y="6" width="12" height="12" rx="3"/><path d="M9 6V2h6v4M9 18v4h6v-4"/>',
  game: '<rect x="2" y="7" width="20" height="11" rx="4"/><path d="M7 11v3M5.5 12.5h3M15 12h.01M17.5 13.5h.01"/>',
  car: '<path d="M5 16V11l2-5h10l2 5v5M3 16h18v3H3zM7 13h.01M17 13h.01"/>',
  cam: '<rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3"/>',
  disc: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2"/>',
  box: '<path d="M21 8 12 3 3 8v8l9 5 9-5zM3 8l9 5 9-5M12 13v8"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  print: '<path d="M6 9V3h12v6M6 18H4a1 1 0 0 1-1-1v-6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6a1 1 0 0 1-1 1h-2"/><rect x="6" y="14" width="12" height="7" rx="1"/>',
  pin: '<path d="M12 17v5M9 3h6l-1 6 3 3v2H7v-2l3-3z"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M6 6l1 15h10l1-15"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  back: '<path d="m15 18-6-6 6-6"/>',
  pause: '<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>',
  play: '<path d="M7 5v14l12-7z"/>',
  reopen: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5"/>',
  note: '<path d="M4 4h16v12H8l-4 4z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  alert: '<path d="M12 3 2 20h20zM12 10v4M12 17h.01"/>',
  next: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  stats: '<path d="M4 20V10M10 20V4M16 20v-7M21 20H3"/>',
  word: '<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5M8.5 12l1.2 5 1.8-4 1.8 4 1.2-5"/>',
};
const icon = (n, cls = '') => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[n] || ''}</svg>`;
function deviceIcon(type) {
  const t = (type || '').toLowerCase();
  if (/phone|mobile|cell/.test(t)) return 'phone';
  if (/tablet|ipad/.test(t)) return 'tablet';
  if (/laptop|macbook|notebook/.test(t)) return 'laptop';
  if (/desktop|tower|computer|server/.test(t)) return 'desktop';
  if (/hdd|ssd|hard drive|disk/.test(t)) return 'drive';
  if (/usb|flash|thumb|\bsd\b|memory card/.test(t)) return 'usb';
  if (/drive/.test(t)) return 'drive';
  if (/cloud|account/.test(t)) return 'cloud';
  if (/watch|wear/.test(t)) return 'watch';
  if (/game|console|xbox|playstation|switch/.test(t)) return 'game';
  if (/vehicle|car|truck/.test(t)) return 'car';
  if (/dvr|nvr|camera|drone/.test(t)) return 'cam';
  if (/optical|dvd|cd|blu/.test(t)) return 'disc';
  return 'box';
}

// ---------------------------------------------------------------------------- shared fragments
const prioPill = (p) => `<span class="pill p-${esc(p)}"><span class="dot"></span>${esc(prioLabel(p))}</span>`;
const whyPills = (why) => why.map(([cls, t]) => `<span class="pill ${cls}">${esc(t)}</span>`).join('');
function caseNums(c) {
  const bits = [];
  if (c.localCaseNo) bits.push(`<span class="mono">${esc(c.localCaseNo)}</span>`);
  if (c.agencyCaseNo || c.agency) bits.push(`<span>${esc(c.agency || 'Agency')}${c.agencyCaseNo ? ` <span class="mono">${esc(c.agencyCaseNo)}</span>` : ''}</span>`);
  if (c.caseAgent) bits.push(`<span>${esc(c.caseAgent)}</span>`);
  return bits.join('<span class="faint">·</span>');
}
function stageMini(c) {
  const act = activeDevs(c), [st] = caseStatus(c);
  const at = new Set(act.map(devStage));
  return `<div class="stage-mini">${S.meta.stages.map((s) => `<i class="${at.has(s.key) ? (c.onHold ? 'on hold' : 'on') : ''}" title="${esc(s.label)}: ${act.filter((d) => devStage(d) === s.key).length}"></i>`).join('')}</div>
    <div class="stage-label">${c.onHold ? '⏸ ' : ''}${esc(st)}${act.length ? ` · ${act.length} active` : ''}</div>`;
}
function chipsInput(key, values, listId, readonly, ph = 'Add…') {
  return `<div class="chips-input" data-chips="${key}">
    ${(values || []).map((v) => `<span class="tag">${esc(v)}${readonly ? '' : `<span class="x" data-action="chip-remove" data-key="${key}" data-val="${esc(v)}">✕</span>`}</span>`).join('')}
    ${readonly ? '' : `<input list="${listId}" placeholder="${esc(ph)}" data-fk="chip-${key}">`}
  </div>`;
}
function datalists() {
  const st = S.settings;
  const dl = (id, arr) => `<datalist id="${id}">${(arr || []).map((v) => `<option value="${esc(v)}">`).join('')}</datalist>`;
  const allTags = [...new Set(S.cases.concat(S.archive).flatMap((c) => c.tags || []))];
  const allAgencies = [...new Set([...(st.agencies || []), ...S.cases.concat(S.archive).map((c) => c.agency).filter(Boolean)])];
  const allJuris = [...new Set([...(st.jurisdictions || []), ...S.cases.concat(S.archive).map((c) => c.jurisdiction).filter(Boolean)])];
  const invTools = inv().filter((i) => !i.retired).map((i) => toolText(snapTool(i)));
  return dl('dl-tools', invTools) + dl('dl-enc', st.encryptionTypes) + dl('dl-devtypes', st.deviceTypes) + dl('dl-agencies', allAgencies) + dl('dl-tags', allTags)
    + dl('dl-juris', allJuris) + dl('dl-methods', st.acqTypes) + dl('dl-formats', st.imageFormats);
}

// ============================================================================ routing
function parseRoute() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  const [name = 'dashboard', id, tab] = parts;
  if (name === 'case' || name === 'archived') return { name, id, tab: tab || 'overview' };
  return { name };
}
async function onRoute() {
  S.route = parseRoute();
  $('#searchResults').hidden = true;
  if (document.activeElement !== $('#globalSearch')) $('#globalSearch').value = '';
  if (S.route.name === 'case' || S.route.name === 'archived') {
    if (!S.current || S.current.id !== S.route.id) {
      try {
        const r = await api('GET', 'cases/' + encodeURIComponent(S.route.id));
        S.current = r.case; S.log = r.log;
      } catch (e) { toast(e.message, true); location.hash = '#/dashboard'; return; }
    }
  } else { S.current = null; S.log = []; }
  if (S.route.name === 'settings') await loadBackups(); else S.inv = null; // inventory draft is rebuilt each visit
  if (S.route.name === 'stats') await loadStats();
  render();
  $('#main').scrollTop = 0;
}
async function refreshLists() {
  let meta;
  [S.cases, S.archive, meta] = await Promise.all([api('GET', 'cases'), api('GET', 'archive'), api('GET', 'meta').catch(() => null)]);
  if (meta) S.meta.backup = meta.backup;
}

// ---------------------------------------------------------------------------- backups
const fmtWhen = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
const fmtSize = (n) => (n > 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB');
function agoText(iso) {
  const m = (Date.now() - new Date(iso)) / 60000;
  if (m < 2) return 'just now';
  if (m < 60) return `${Math.round(m)} min ago`;
  if (new Date(iso).toDateString() === new Date().toDateString()) return 'today ' + new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const d = Math.round(m / 1440);
  return d <= 1 ? 'yesterday' : `${d} days ago`;
}
// ok · warn (old / never) · bad (last attempt failed) · none (nothing to back up yet)
function backupHealth() {
  const b = S.meta && S.meta.backup; if (!b) return null;
  if (b.lastError && (!b.lastOk || b.lastErrorAt > b.lastOk)) return { level: 'bad', text: 'Backup failing', detail: b.lastError };
  if (!b.lastOk) return b.hasData ? { level: 'warn', text: 'Never backed up', detail: b.auto ? 'The first automatic backup runs shortly.' : 'Automatic backups are off.' } : { level: 'none', text: 'No backups yet' };
  if (b.ageDays > 2 && b.hasData) return { level: 'warn', text: `Last backup ${agoText(b.lastOk)}`, detail: b.auto ? '' : 'Automatic backups are off.' };
  return { level: 'ok', text: `Backed up ${agoText(b.lastOk)}` };
}
async function loadBackups() { try { S.bk = await api('GET', 'backups'); S.meta.backup = S.bk.status; } catch (e) { toast(e.message, true); } }
function restoreModal(src, info) {
  const counts = info.counts || {};
  openModal({
    title: 'Restore this backup?', size: 'sm',
    body: `<div class="ms-head">${icon('archive')}<div><b>${esc(fmtWhen(info.created))}</b><div class="muted" style="font-size:12px">${esc(src.name || src.path)} · v${esc(info.version || '?')} · ${counts.active ?? '?'} active, ${counts.archive ?? '?'} archived</div></div></div>
      <ul class="rs-list">
        <li><b>Everything goes back to how it was at that moment.</b> Cases, devices and log entries added after it won't be in the app.</li>
        <li>First, your current data is <b>backed up</b> and <b>moved aside</b> into a <span class="mono">_replaced-by-restore-…</span> folder inside the data folder. Nothing is deleted.</li>
        <li>Every restored case gets a log entry recording the restore.</li>
      </ul>
      <label class="row" style="gap:8px;cursor:pointer;margin-top:12px"><input type="checkbox" required style="accent-color:var(--bad)"> I understand. Restore it.</label>`,
    foot: `<button type="button" class="btn" data-action="close-modal">Cancel</button><button type="submit" class="btn danger">Restore</button>`,
    onSubmit: async () => {
      const btn = $('#modalRoot button[type=submit]'); btn.disabled = true; btn.textContent = 'Restoring…';
      let r;
      try { r = await api('POST', 'backups/restore', src); } catch (e) { btn.disabled = false; btn.textContent = 'Restore'; throw e; }
      closeModal();
      [S.meta, S.settings] = await Promise.all([api('GET', 'meta'), api('GET', 'settings')]);
      S.current = null; S.log = [];
      await refreshLists(); await loadBackups();
      toast(`Restored the backup from ${fmtWhen(r.created)}. Safety copy: ${r.safety}`);
      render();
    },
  });
}
function backupCard() {
  const bk = S.bk, b = (bk && bk.status) || (S.meta.backup || {}), h = backupHealth() || { level: 'none', text: '' };
  const list = (bk && bk.backups) || [];
  const kind = (e) => (e.preRestore ? '<span class="pill" style="color:var(--p-high)">Before restore</span>' : e.reason === 'auto' ? '<span class="pill">Daily</span>' : '<span class="pill">Manual</span>');
  const desk = S.meta.desktop;
  return `<div class="card" id="backups" style="margin-top:18px">
    <div class="row" style="justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap">
      <div><div class="section-title" style="margin:0">Backups</div>
        <div class="bk-status ${h.level}"><span class="bk-dot"></span>${esc(h.text)}${b.lastOk ? ` <span class="faint">· ${esc(fmtWhen(b.lastOk))}</span>` : ''}</div>
        ${h.detail ? `<div class="faint" style="font-size:12px;margin-top:2px">${esc(h.detail)}</div>` : ''}</div>
      <div class="row" style="gap:8px"><button class="btn primary" data-action="backup-now">${icon('check')}Back up now</button>
        ${desk ? `<button class="btn" data-action="backup-restore-file">Restore from file…</button>` : ''}</div></div>
    <div class="muted" style="font-size:13px;margin:10px 0 12px">Each backup is one zip of every case, the archive, the trash and your settings, with a SHA-256 checksum for every file. It's checked after it's written, and checked again before any restore.</div>
    <div class="row wrap" style="gap:10px"><span class="muted">Saved to:</span><span class="mono" style="color:var(--text)">${esc(b.dir || '')}</span>
      <button class="btn sm" data-action="backup-folder-open">${icon('folder')}Open</button>
      ${desk ? `<button class="btn sm" data-action="backup-folder-change">Change…</button>` : ''}
      ${b.default === false ? `<button class="btn sm ghost" data-action="backup-folder-default">Use default</button>` : ''}</div>
    ${b.sameDrive ? `<div class="bk-warn">⚠ Backups are on the same drive as your case data, so one disk failure takes out both. ${desk ? 'Use <b>Change…</b> to pick another drive or a network share.' : 'Set a backup folder on another drive.'}</div>` : ''}
    <div class="row wrap" style="gap:18px;margin-top:12px">
      <div class="row" style="gap:10px"><span class="muted">Daily automatic backup</span><div class="seg"><button class="${b.auto ? 'on' : ''}" data-action="backup-auto" data-val="on">On</button><button class="${b.auto ? '' : 'on'}" data-action="backup-auto" data-val="off">Off</button></div></div>
      <div class="row" style="gap:10px"><span class="muted">Keep the last</span><div class="seg">${[7, 14, 30, 60, 90].map((n) => `<button class="${+b.keep === n ? 'on' : ''}" data-action="backup-keep" data-val="${n}">${n}</button>`).join('')}</div><span class="faint" style="font-size:12px">Older ones are removed. "Before restore" copies are always kept.</span></div>
    </div>
    <table class="table" style="margin-top:14px"><thead><tr><th>Made</th><th>Type</th><th>Cases</th><th>Size</th><th>Version</th><th></th></tr></thead><tbody>
    ${list.map((e) => `<tr><td>${e.unreadable ? `<span style="color:var(--bad)">Unreadable</span> <span class="faint mono">${esc(e.name)}</span>` : esc(fmtWhen(e.created))}</td><td>${kind(e)}</td>
      <td class="muted">${e.counts ? `${e.counts.active} active · ${e.counts.archive} archived` : '—'}</td><td class="muted">${fmtSize(e.size)}</td><td class="muted">${esc(e.version || '')}</td>
      <td style="text-align:right;white-space:nowrap"><button class="btn sm ghost" data-action="backup-verify" data-name="${esc(e.name)}">Verify</button>
        ${e.unreadable ? '' : `<button class="btn sm" data-action="backup-restore" data-name="${esc(e.name)}">Restore…</button>`}</td></tr>`).join('')
      || `<tr><td colspan="6" class="empty">${bk ? 'No backups yet. Press <b>Back up now</b> to make the first one.' : 'Loading…'}</td></tr>`}
    </tbody></table></div>`;
}

// ============================================================================ render
function render() {
  const ae = document.activeElement;
  const fk = ae && ae.dataset ? ae.dataset.fk : null;
  let sel = null;
  try { sel = fk ? [ae.selectionStart, ae.selectionEnd] : null; } catch { sel = null; }
  const typed = fk && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA') && ae.type !== 'checkbox' ? ae.value : null;

  Radar.stop(); Sphere.stop();
  if (S.route.name !== 'dashboard') { Sphere.selId = null; Sphere.dist = Sphere.HOME.dist; Sphere.cxOff = 0; Sphere.target = null; document.body.classList.remove('sph-lock'); }
  renderNav();
  const r = S.route;
  const views = { dashboard: viewDashboard, board: viewBoard, cases: viewCases, archive: viewArchive, stats: viewStats, settings: viewSettings, case: viewCase, archived: viewCase };
  $('#page').innerHTML = (views[r.name] || viewDashboard)() + datalists();
  if (r.name === 'board') wireBoard();
  if ((r.name === 'dashboard' || !views[r.name]) && $('#radar')) {
    (radarMode() === 'sphere' ? Sphere : Radar).mount($('#radar'), S.cases);
    if (S._lastView !== 'dashboard') countUp($('#page'));
  }
  S._lastView = r.name;

  if (fk) {
    const el = $(`[data-fk="${CSS.escape(fk)}"]`);
    if (el) { if (typed !== null && el.value !== typed) el.value = typed; el.focus(); try { if (sel && sel[0] != null) el.setSelectionRange(sel[0], sel[1]); } catch { /* not text */ } }
  }
}

function renderNav() {
  const r = S.route.name;
  const act = r === 'case' ? 'cases' : r === 'archived' ? 'archive' : r;
  const items = [
    ['dashboard', 'dash', 'Dashboard'],
    ['board', 'board', 'Board'],
    ['cases', 'list', 'All Cases', S.cases.length],
    ['archive', 'archive', 'Archive', S.archive.length],
    ['stats', 'stats', 'Stats'],
    ['settings', 'settings', 'Settings'],
  ];
  $('#nav').innerHTML = items.map(([k, ic, label, n]) =>
    `<a class="nav-item ${act === k ? 'active' : ''}" href="#/${k}">${icon(ic)}${label}${n !== undefined ? `<span class="count">${n}</span>` : ''}</a>`).join('');
  const h = backupHealth(), chip = $('#backupChip');
  if (chip) { chip.hidden = !h || h.level === 'none'; if (h) { chip.className = 'bk-chip ' + h.level; chip.innerHTML = `<span class="bk-dot"></span>${esc(h.text)}`; chip.title = h.detail || 'Backups: open Settings'; } }
}

// ---------------------------------------------------------------------------- dashboard
function heat(d) {
  if (d === null) return 'var(--faint)';
  if (d < 0) return 'var(--bad)';
  if (d === 0) return 'var(--p-critical)';
  if (d <= 3) return 'var(--p-high)';
  if (d <= 7) return 'var(--p-medium)';
  return 'var(--accent)';
}
const dueText = (d) => d === null ? 'no date' : d < 0 ? `${-d}d overdue` : d === 0 ? 'due today' : d === 1 ? 'tomorrow' : `in ${d}d`;

function backupBanner() {
  const h = backupHealth(); if (!h || (h.level !== 'bad' && h.level !== 'warn')) return '';
  return `<div class="bk-banner ${h.level}"><span class="bk-dot"></span><div><b>${esc(h.text)}.</b> ${esc(h.detail || 'Your case data hasn\'t been backed up recently.')}</div>
    <div class="row" style="gap:8px;margin-left:auto"><button class="btn sm primary" data-action="backup-now">Back up now</button><a class="btn sm" href="#/settings">Backup settings</a></div></div>`;
}
function viewDashboard() {
  const cases = S.cases.map((c) => ({ c, u: urgency(c) })).sort((a, b) => b.u.score - a.u.score);
  const queue = deviceQueue();
  const overdueTasks = queue.filter((x) => x.due !== null && x.due < 0).length;
  const overdueCases = S.cases.filter((c) => daysUntil(c.dueDate) !== null && daysUntil(c.dueDate) < 0).length;
  const due7 = S.cases.filter((c) => { const d = daysUntil(c.dueDate); return d !== null && d >= 0 && d <= 7; }).length;
  const hot = S.cases.filter((c) => c.priority === 'critical' || c.priority === 'high').length;
  const devPending = S.cases.flatMap(activeDevs).filter((d) => devStage(d) !== 'intake').length;
  const devWaiting = S.cases.flatMap(activeDevs).length - devPending;
  const hr = new Date().getHours();
  const greet = hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening';
  const name = S.settings.examiner ? ', ' + esc(S.settings.examiner.split(' ')[0]) : '';

  if (!S.cases.length) {
    return `<div class="page-head"><div><div class="hud-label">Situation report</div><h1>${greet}${name}</h1><div class="sub">No active cases yet.</div></div></div>
      <div class="card hud empty" style="padding:70px 20px"><div class="big">🛰️</div>
      <div style="font-size:17px;font-weight:600;color:var(--text);margin-bottom:6px">Your radar is clear</div>
      <div style="margin-bottom:18px">Add a case and its devices, and they show up in the galaxy, the runway and your work queue.</div>
      <button class="btn primary" data-action="new-case">${icon('plus')}New Case</button></div>`;
  }
  const stat = (n, label, cls, ic) => `<div class="stat ${cls}"><div class="stat-ic">${icon(ic)}</div><div class="n" data-count="${n}">${n}</div><div class="l">${label}</div></div>`;
  return `
  <div class="page-head">
    <div><div class="hud-label">Situation report · ${new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}</div>
      <h1>${greet}${name}</h1><div class="sub">${overdueCases + overdueTasks ? `<span style="color:var(--bad)">${overdueCases + overdueTasks} thing${overdueCases + overdueTasks > 1 ? 's' : ''} overdue.</span> ` : 'Nothing overdue. '}${radarMode() === 'sphere' ? 'Highest on the globe = do it first.' : 'Closest to the centre of the radar = do it first.'}</div></div>
    <div class="actions"><a class="btn" href="#/board">${icon('board')}Board</a><button class="btn primary" data-action="new-case">${icon('plus')}New Case</button></div>
  </div>${backupBanner()}
  <div class="stats">
    ${stat(S.cases.length, 'Active cases', '', 'folder')}
    ${stat(hot, 'Critical / high', hot ? 'warn' : '', 'flag')}
    ${stat(due7, 'Due in 7 days', due7 ? 'warn' : '', 'clock')}
    ${stat(overdueCases + overdueTasks, `Overdue · ${overdueCases} case${overdueCases === 1 ? '' : 's'} · ${overdueTasks} device${overdueTasks === 1 ? '' : 's'}`, overdueCases + overdueTasks ? 'bad' : 'ok', 'alert')}
    ${stat(devPending, `Devices in progress${devWaiting ? ` · ${devWaiting} not started` : ''}`, '', 'phone')}
  </div>
  <div class="dash2">
    <div class="card hud radar-card ${radarMode() === 'sphere' ? 'space' : ''}">
      <div class="card-head"><h3>Case ${radarMode() === 'sphere' ? 'Galaxy' : 'Radar'}</h3><span class="hint">${radarMode() === 'sphere' ? 'higher = due sooner · red cap = overdue · wedge = where its devices are · drag to orbit · scroll to fly · click a star' : 'centre = most urgent · slice = stage · colour = priority · size = devices'}</span>
        <div class="seg sm" style="margin-left:auto"><button class="${radarMode() === 'sphere' ? 'on' : ''}" data-action="radar-mode" data-val="sphere">3D</button><button class="${radarMode() === 'flat' ? 'on' : ''}" data-action="radar-mode" data-val="flat">Flat</button></div></div>
      <div class="radar-wrap" id="radar"><canvas></canvas><div class="radar-tip"></div>
        ${radarMode() === 'sphere' ? `<div class="sph-ctl"><button data-sph="full" title="Full screen (Esc to exit)">⛶</button><button data-sph="spin" title="Auto-rotate">⟳</button><button data-sph="in" title="Fly in">+</button><button data-sph="out" title="Fly out">−</button><button data-sph="reset" title="Reset view">⌂</button></div><div class="sph-detail"></div>` : ''}</div>
      <div class="radar-legend">${S.meta.priorities.map((p) => `<span><i style="background:var(--p-${p.key});box-shadow:0 0 8px var(--p-${p.key})"></i>${esc(p.label)}</span>`).join('')}
        <span><i class="pulse-dot"></i>Overdue</span><span><i class="link-dot"></i>Same agency / agent</span></div>
    </div>
    <div class="dash-col">
      ${nextActionCard(queue[0])}
      ${benchCard()}
      <div class="card">${upNext(queue.slice(1))}</div>
    </div>
  </div>
  <div class="card hud" style="margin-top:20px">
    <div class="card-head"><h3>Deadline Runway</h3><span class="hint">next 3 weeks · every lane is a case · click to open</span></div>
    ${runway(S.cases)}
  </div>
  <div class="dash" style="margin-top:20px">
    <div class="card">
      <div class="card-head"><h3>Focus Queue</h3><span class="hint">all cases ranked · pin one to force it to the top</span></div>
      ${cases.slice(0, 8).map(({ c, u }, i) => focusItem(c, u, i)).join('')}
      ${cases.length > 8 ? `<div style="text-align:center;margin-top:10px"><a class="btn sm ghost" href="#/cases">View all ${cases.length} cases →</a></div>` : ''}
    </div>
    <div class="card">${pipeline()}</div>
  </div>`;
}

// the one button that completes a device's current stage (opens the milestone dialog)
function msBtn(c, d, cls = '') {
  if (!devActive(d)) return '';
  return `<button class="btn ${cls}" data-action="ms-open" data-case="${c.id}" data-dev="${d.id}" title="${esc(STAGE_NEXT[devStage(d)].verb)} → ${esc(stageLabel(nextStageKey(devStage(d))))}">${icon('check')}${esc(STAGE_NEXT[devStage(d)].btn)}</button>`;
}
function nextActionCard(x) {
  if (!x) return `<div class="card hud next-card"><div class="hud-label">Next action</div><div class="na-text">Nothing in the queue ✨</div><div class="muted">Add devices to a case and their next step appears here.</div></div>`;
  const { c, d, due } = x;
  const todo = devOpenTasks(d)[0];
  return `<div class="card hud next-card" data-case-id="${c.id}" style="--hc:${heat(due)}">
    <div class="row"><div class="hud-label">Next action</div><span class="grow"></span><span class="na-due" style="color:${heat(due)}">${d.bench ? '⚡ on bench · ' : ''}${dueText(due)}</span></div>
    <div class="na-text">${esc(STAGE_NEXT[devStage(d)].todo(devName(d)))}</div>
    <div class="na-dev">${icon(deviceIcon(d.type))}<span>${esc(devDesc(d) || d.type || '')}</span>${devPipe(d)}</div>
    ${todo ? `<div class="muted" style="font-size:12.5px;margin:-2px 0 10px">To-do: ${todo.flag ? '⚑ ' : ''}${esc(todo.text)}</div>` : ''}
    <div class="na-case" data-action="open-case" data-id="${c.id}">${sigil(c, 30)}<div><b>${caseLabel(c)}</b><div class="muted" style="font-size:12px">${caseSub(c)}</div></div>${prioPill(devPrio(c, d))}</div>
    <div class="row" style="margin-top:14px;gap:8px">
      ${msBtn(c, d, 'primary')}
      <button class="btn" data-action="open-device" data-id="${c.id}" data-dev="${d.id}">Open device</button>
    </div>
  </div>`;
}

// what's physically on my bench right now, across every case
function benchCard() {
  const items = S.cases.flatMap((c) => activeDevs(c).filter((d) => d.bench).map((d) => ({ c, d })))
    .sort((a, b) => (PRIO_W[devPrio(b.c, b.d)] ?? 30) - (PRIO_W[devPrio(a.c, a.d)] ?? 30));
  return `<div class="card bench-card"><div class="card-head"><h3>⚡ On My Bench</h3><span class="hint">${items.length ? `${items.length} device${items.length > 1 ? 's' : ''} in hand` : 'devices you are working now'}</span></div>
    ${items.length ? items.map(({ c, d }) => `<div class="bn-row" data-action="open-device" data-id="${c.id}" data-dev="${d.id}" data-case-id="${c.id}" style="--pc:var(--p-${devPrio(c, d)})">
        <span class="bn-ico">${icon(deviceIcon(d.type))}</span>
        <div class="bn-txt"><div><b>${esc(devName(d))}</b> <span class="muted">${esc(d.makeModel || d.type || '')}</span></div>
          <div class="bn-case">${caseLabel(c, 'sm')}</div>
          <div class="bn-next">${devPipe(d)} <span>${esc(stageLabel(devStage(d)))}</span></div></div>
        ${msBtn(c, d, 'sm')}
      </div>`).join('') : `<div class="faint" style="font-size:12.5px;padding:4px 2px 2px">Tap <b>⚡</b> on the devices you're physically working. They'll show here and jump to the top of your queue.</div>`}
  </div>`;
}

function upNext(list) {
  const lim = S.showAllTasks ? list.length : 9;
  return `<div class="card-head"><h3>Up Next</h3><span class="hint">every device you're working · overdue → ⚡ bench → soonest</span></div>
    ${list.length ? list.slice(0, lim).map(({ c, d, due }, i) => `<div class="mq-row" data-case-id="${c.id}" style="--hc:${heat(due)}">
      <span class="mq-n">${i + 2}</span>
      <button class="mq-ok" data-action="ms-open" data-case="${c.id}" data-dev="${d.id}" title="${esc(STAGE_NEXT[devStage(d)].btn)}">${icon('check')}</button>
      <div class="mq-txt"><div>${d.bench ? '<span class="flag" style="color:#ffd23f">⚡</span> ' : ''}${esc(STAGE_NEXT[devStage(d)].todo(devName(d)))} <span class="muted" style="font-size:12px">${esc(d.makeModel || '')}</span></div>
        <div class="mq-case" data-action="open-device" data-id="${c.id}" data-dev="${d.id}">${sigil(c, 14)}${caseLabel(c, 'sm')}</div></div>
      <span class="mq-due">${dueText(due)}</span>
    </div>`).join('') : '<div class="empty" style="padding:16px">Nothing else queued.</div>'}
    ${list.length > 9 ? `<div style="text-align:center;margin-top:8px"><button class="btn sm ghost" data-action="toggle-all-tasks">${S.showAllTasks ? 'Show fewer' : `Show all ${list.length}`}</button></div>` : ''}`;
}

function pipeline() {
  const st = S.meta.stages;
  const devs = S.cases.flatMap((c) => activeDevs(c).map((d) => ({ c, d })));
  const counts = st.map((s) => devs.filter((x) => devStage(x.d) === s.key));
  const max = Math.max(1, ...counts.map((x) => x.length));
  const released = S.cases.reduce((n, c) => n + (c.devices || []).filter(devReleased).length, 0);
  return `<div class="card-head"><h3>Device Pipeline</h3><span class="hint">every device you're working, by stage</span><span class="right"><a class="btn sm ghost" href="#/board">Board →</a></span></div>
    <div class="pipe">${st.map((s, i) => {
      const n = counts[i].length; const cs = [...new Map(counts[i].map((x) => [x.c.id, x.c])).values()];
      return `<a class="pipe-node ${n ? 'has' : ''}" href="#/board" style="--k:${n / max}">
        <div class="pipe-orb"><span>${n}</span></div><div class="pipe-l">${esc(s.label)}</div>
        <div class="pipe-sig">${cs.slice(0, 4).map((c) => sigil(c, 16)).join('')}${cs.length > 4 ? `<span class="faint">+${cs.length - 4}</span>` : ''}</div></a>`;
    }).join('<div class="pipe-link"><i></i></div>')}</div>
    <div class="muted" style="font-size:12.5px;margin-top:10px">${released ? `✓ ${released} released in active cases` : ''}${S.cases.some((c) => c.onHold) ? `${released ? ' · ' : ''}⏸ ${S.cases.filter((c) => c.onHold).length} case${S.cases.filter((c) => c.onHold).length > 1 ? 's' : ''} on hold` : ''}</div>`;
}

function focusItem(c, u, i) {
  const nt = nextTask(c);
  return `<div class="focus-item ${i === 0 ? 'top' : ''}" data-action="open-case" data-id="${c.id}" style="--h:${caseHue(c)}">
    <span class="prio-bar" style="background:var(--p-${c.priority});box-shadow:0 0 10px var(--p-${c.priority})"></span>
    <div class="rank-sig">${sigil(c, 38)}<span class="rank-n">${i + 1}</span></div>
    <div style="min-width:0">
      <div class="t">${caseLabel(c)} ${prioPill(c.priority)}</div>
      <div class="meta">${caseSub(c) || '<span class="faint">No agency / agent yet</span>'}</div>
      ${u.why.length ? `<div class="why">${whyPills(u.why)}</div>` : ''}
      ${nt ? `<div class="next"><b>Next:</b> ${nt.bench ? '<span style="color:#ffd23f">⚡</span> ' : ''}${esc(nt.text)} <span class="muted">${esc(nt.d.makeModel || '')}</span>${nt.due !== null ? ` <span class="muted">· ${dueText(nt.due)}</span>` : ''}</div>`
        : (c.devices || []).length ? '' : '<div class="next faint">No devices yet</div>'}
    </div>
    <div>${stageMini(c)}</div>
  </div>`;
}

function taskRow(t, c, showCase, readonly, showDev = true) {
  const d = t.due ? daysUntil(t.due) : null;
  const dv = t._dev || '';
  return `<div class="task-row ${t.done ? 'done' : ''}">
    <input type="checkbox" class="check" ${t.done ? 'checked' : ''} ${readonly ? 'disabled' : ''} data-action="toggle-task" data-case="${c.id}" data-dev="${dv}" data-task="${t.id}">
    <div class="txt"><span>${t.flag ? '<span class="flag">⚑</span> ' : ''}${esc(t.text)}</span>
      ${d !== null && !t.done ? ` <span class="pill ${dueClass(d, 3)}" style="margin-left:4px">${d < 0 ? `${-d}d overdue` : 'Due ' + rel(d)}</span>` : ''}
      ${t.done && t.completedAt ? ` <span class="faint" style="font-size:12px">done ${fmtDate(t.completedAt.slice(0, 10))}</span>` : ''}
      ${dv && showDev ? ' ' + devChip(c, dv) : ''}
      ${showCase ? `<div class="case" data-action="open-case" data-id="${c.id}">${caseLabel(c, 'sm')}</div>` : ''}
    </div>
    ${readonly ? '' : `<div class="acts">
      <button class="btn icon ghost sm" title="Flag as important" data-action="flag-task" data-case="${c.id}" data-dev="${dv}" data-task="${t.id}">${icon('flag')}</button>
      <button class="btn icon ghost sm" title="Edit" data-action="edit-task" data-case="${c.id}" data-dev="${dv}" data-task="${t.id}">${icon('edit')}</button>
      ${showCase ? '' : `<button class="btn icon ghost sm" title="Delete" data-action="delete-task" data-case="${c.id}" data-dev="${dv}" data-task="${t.id}">${icon('trash')}</button>`}
    </div>`}
  </div>`;
}

// ---------------------------------------------------------------------------- board
// Devices are the cards; within each column they're grouped under their case number.
function viewBoard() {
  const f = S.board.prio;
  const cases = S.cases.map((c) => ({ c, u: urgency(c).score })).sort((a, b) => b.u - a.u);
  const released = S.cases.reduce((n, c) => n + (c.devices || []).filter(devReleased).length, 0);
  const notReq = S.cases.reduce((n, c) => n + (c.devices || []).filter((d) => d.notRequested).length, 0);
  return `<div class="page-head"><div><h1>Board</h1><div class="sub">Every device you're working, by stage and grouped by case. Drag a device to the next column (or press ✓) to log that step.</div></div>
    <div class="actions">${prioSeg('board-prio', f)}<button class="btn primary" data-action="new-case">${icon('plus')}New Case</button></div></div>
    <div class="board dboard">${S.meta.stages.map((st) => {
      const groups = cases.map(({ c }) => ({ c, ds: activeDevs(c).filter((d) => devStage(d) === st.key && (!f || devPrio(c, d) === f)) })).filter((g) => g.ds.length);
      // a case with no devices yet still needs to show up somewhere
      if (st.key === 'intake') cases.forEach(({ c }) => { if (!(c.devices || []).length && (!f || c.priority === f)) groups.push({ c, ds: [] }); });
      const n = groups.reduce((k, g) => k + g.ds.length, 0);
      return `<div class="col" data-stage="${st.key}"><div class="col-head">${esc(st.label)} <span class="n">${n}</span></div>
        ${groups.map(({ c, ds }) => boardGroup(c, ds)).join('') || '<div class="faint" style="text-align:center;padding:20px 0;font-size:12.5px">Drop devices here</div>'}</div>`;
    }).join('')}</div>
    ${released || notReq ? `<div class="muted" style="font-size:12.5px;margin-top:12px">${released ? `✓ ${released} device${released > 1 ? 's' : ''} released (returned / booked in) — still listed in their case.` : ''} ${notReq ? `${notReq} not requested for exam — kept in their case, off the board.` : ''}</div>` : ''}`;
}
function boardGroup(c, ds) {
  return `<div class="bgroup" style="--h:${caseHue(c)};--pc:var(--p-${c.priority})">
    <div class="bg-head" data-action="open-case" data-id="${c.id}">${sigil(c, 18)}<span class="bg-no">${c.pinned ? '📌 ' : ''}${esc(leadNo(c) || caseName(c))}</span><span class="bg-name">${leadNo(c) ? esc(caseName(c)) : ''}</span>${c.onHold ? '<span class="pill warn sm">⏸</span>' : ''}</div>
    ${ds.map((d) => { const dd = daysUntil(d.due); return `<div class="dcard ${d.bench ? 'bench' : ''}" draggable="true" data-case="${c.id}" data-dev="${d.id}" data-action="open-device" data-id="${c.id}" style="--pc:var(--p-${devPrio(c, d)})">
      <span class="dc-ico">${d.bench ? '⚡' : icon(deviceIcon(d.type))}</span>
      <div class="dc-t"><b>${esc(devName(d))}${dd !== null ? ` <span class="pill sm ${dueClass(dd, 3)}">${dd < 0 ? `${-dd}d over` : rel(dd)}</span>` : ''}</b><span>${esc(d.makeModel || d.type || '')}</span></div>
      <button class="dc-ok" data-action="ms-open" data-case="${c.id}" data-dev="${d.id}" title="${esc(STAGE_NEXT[devStage(d)].btn)}">${icon('check')}</button>
    </div>`; }).join('') || `<div class="faint" style="font-size:12px;padding:4px 8px 6px">No devices yet</div>`}
  </div>`;
}
function wireBoard() {
  $$('.dcard').forEach((el) => {
    el.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', el.dataset.case + '|' + el.dataset.dev); el.classList.add('dragging'); });
    el.addEventListener('dragend', () => el.classList.remove('dragging'));
  });
  $$('.col').forEach((col) => {
    col.addEventListener('dragover', (e) => { e.preventDefault(); col.classList.add('drag-over'); });
    col.addEventListener('dragleave', (e) => { if (!col.contains(e.relatedTarget)) col.classList.remove('drag-over'); });
    col.addEventListener('drop', (e) => {
      e.preventDefault(); col.classList.remove('drag-over');
      const [cid, did] = e.dataTransfer.getData('text/plain').split('|');
      const c = getCase(cid), d = c && findDev(c, did);
      if (d) moveDevice(c, d, col.dataset.stage);
    });
  });
}
// one step forward = that stage's milestone dialog; anything else = a plain "move" with an optional note
function moveDevice(c, d, target) {
  const cur = devStage(d);
  if (target === cur) return;
  if (target === nextStageKey(cur)) return milestoneModal(c.id, d.id);
  return moveModal(c.id, d.id, target);
}
function prioSeg(action, cur, includeAll = true) {
  const opts = (includeAll ? [{ key: '', label: 'All' }] : []).concat(S.meta.priorities);
  return `<div class="seg prio">${opts.map((p) => `<button class="${cur === p.key ? 'on' : ''} ${p.key ? 'p-' + p.key : ''}" data-action="${action}" data-val="${p.key}">${esc(p.label)}</button>`).join('')}</div>`;
}

// ---------------------------------------------------------------------------- cases list
function caseMatches(c, q) {
  if (!q) return true;
  const hay = [c.title, c.localCaseNo, c.agencyCaseNo, c.labRequestNo, c.agency, c.caseAgent, c.offense, c.authorityRef, c.notes, c.disposition, c.jurisdiction,
    ...(c.suspects || []), ...(c.tags || []), ...(c.tools || []),
    ...(c.devices || []).flatMap((d) => [devHay(d), d.notes, d.encType]),
    ...(c.tasks || []).map((t) => t.text)].join(' ').toLowerCase();
  return q.toLowerCase().split(/\s+/).every((w) => hay.includes(w));
}
function viewCases() {
  const L = S.list;
  let rows = S.cases.filter((c) => caseMatches(c, L.q) && (!L.prio || c.priority === L.prio) && (!L.stage || caseStatus(c)[0] === L.stage))
    .map((c) => ({ c, u: urgency(c) }));
  const key = {
    score: (r) => -r.u.score, title: (r) => caseText(r.c).toLowerCase(), prio: (r) => PRIO_ORDER[r.c.priority],
    stage: (r) => stageIdx(vStage(r.c)), due: (r) => r.c.dueDate || '9999', agency: (r) => (r.c.agency || '').toLowerCase(),
    updated: (r) => -(new Date(r.c.updated).getTime() || 0), received: (r) => r.c.receivedDate || '',
  }[L.sort] || ((r) => -r.u.score);
  rows.sort((a, b) => { const x = key(a), y = key(b); return (x < y ? -1 : x > y ? 1 : 0) * L.dir; });
  const th = (k, label) => `<th data-action="sort" data-key="${k}">${label}${L.sort === k ? (L.dir === 1 ? ' ↑' : ' ↓') : ''}</th>`;
  return `<div class="page-head"><div><h1>All Active Cases</h1><div class="sub">${S.cases.length} active · click a column to sort</div></div>
    <div class="actions"><button class="btn primary" data-action="new-case">${icon('plus')}New Case</button></div></div>
    <div class="filters">
      <input class="input" style="width:280px" placeholder="Filter…" value="${esc(L.q)}" data-input="list-q" data-fk="list-q">
      ${prioSeg('list-prio', L.prio)}
      <select class="input" data-change="list-stage"><option value="">Any status</option>${['Not started', 'In progress', 'Complete'].map((x) => `<option ${L.stage === x ? 'selected' : ''}>${x}</option>`).join('')}</select>
    </div>
    <div class="card" style="padding:4px 6px">
    <table class="table"><thead><tr>
      ${th('score', 'Rank')}${th('title', 'Case')}${th('prio', 'Priority')}${th('stage', 'Status')}${th('agency', 'Agency')}<th>Devices</th>${th('due', 'Due')}${th('updated', 'Updated')}
    </tr></thead><tbody>
    ${rows.map(({ c, u }, i) => {
      const dd = daysUntil(c.dueDate); const act = activeDevs(c).length, all = (c.devices || []).length;
      return `<tr data-action="open-case" data-id="${c.id}">
        <td class="muted">${L.sort === 'score' && L.dir === 1 ? i + 1 : ''}${c.pinned ? ' 📌' : ''}</td>
        <td><div class="row" style="gap:10px">${sigil(c, 30)}<div><div style="font-weight:600">${caseLabel(c)}</div><div class="muted" style="font-size:12px">${caseSub(c)}</div></div></div></td>
        <td>${prioPill(c.priority)}</td>
        <td><span class="pill ${caseStatus(c)[1]}">${caseStatus(c)[0]}</span>${c.onHold ? ' <span class="pill warn">Hold</span>' : ''}</td>
        <td>${esc(c.agency)}<div class="muted" style="font-size:12px">${esc(c.caseAgent)}</div></td>
        <td>${all ? `${act} active <span class="faint">/ ${all}</span>` : '<span class="faint">–</span>'}</td>
        <td>${dd !== null ? `<span class="pill ${dueClass(dd)}">${fmtDate(c.dueDate)}</span>` : '<span class="faint">–</span>'}</td>
        <td class="muted" style="font-size:12.5px">${fmtTs(c.updated)}</td></tr>`;
    }).join('') || `<tr><td colspan="8" class="empty">No matching cases.</td></tr>`}
    </tbody></table></div>`;
}

// ---------------------------------------------------------------------------- archive
function viewArchive() {
  const rows = S.archive.filter((c) => caseMatches(c, S.archiveQ));
  return `<div class="page-head"><div><h1>Archive</h1><div class="sub">${S.archive.length} closed case${S.archive.length === 1 ? '' : 's'} · each one is a self-contained folder with its record, log and printable summary</div></div>
    <div class="actions"><button class="btn" data-action="open-data-folder">${icon('folder')}Open data folder</button></div></div>
    <div class="filters"><input class="input" style="width:340px" placeholder="Search archive (case #, serial, agent, tool…)" value="${esc(S.archiveQ)}" data-input="archive-q" data-fk="archive-q"></div>
    <div class="card" style="padding:4px 6px"><table class="table"><thead><tr><th>Closed</th><th>Case</th><th>Agency</th><th>Offense</th><th>Devices</th><th>Disposition</th></tr></thead><tbody>
    ${rows.map((c) => `<tr data-action="open-archived" data-id="${c.id}">
      <td class="muted">${fmtDate((c.archivedAt || '').slice(0, 10), true)}</td>
      <td><div class="row" style="gap:10px">${sigil(c, 30)}<div><div style="font-weight:600">${caseLabel(c)}</div><div class="muted" style="font-size:12px">${caseSub(c)}</div></div></div></td>
      <td>${esc(c.agency)}<div class="muted" style="font-size:12px">${esc(c.caseAgent)}</div></td>
      <td>${esc(c.offense)}</td><td>${(c.devices || []).length}</td>
      <td class="muted" style="max-width:280px">${esc(c.disposition)}</td></tr>`).join('') || `<tr><td colspan="6" class="empty">${S.archive.length ? 'No matches.' : 'Closed cases will show up here.'}</td></tr>`}
    </tbody></table></div>`;
}

// ---------------------------------------------------------------------------- settings
function viewSettings() {
  const st = S.settings;
  if (!S.inv) S.inv = clone(inv());
  const ta = (key, label, hint, rows = 7) => `<div class="card"><div class="field"><label>${label}</label><textarea class="input" rows="${rows}" data-setting="${key}" data-fk="set-${key}">${esc((st[key] || []).join('\n'))}</textarea><span class="faint" style="font-size:12px">${hint}</span></div></div>`;
  return `<div class="page-head"><div><h1>Settings</h1><div class="sub">Everything here saves as you go.</div></div></div>
    <div class="card" style="margin-bottom:18px"><div class="card-head"><h3>This installation</h3><span class="hint">Stamped on every case log entry and printed on case references.</span></div>
      <div class="grid3">
        <div class="field"><label>Examiner name</label><input class="input" data-setting-s="examiner" data-fk="set-examiner" value="${esc(st.examiner)}" placeholder="Det. Jane Smith"></div>
        <div class="field"><label>ID / badge #</label><input class="input" data-setting-s="examinerId" data-fk="set-examinerId" value="${esc(st.examinerId)}" placeholder="e.g. 4471"></div>
        <div class="field"><label>Unit / agency</label><input class="input" data-setting-s="unit" data-fk="set-unit" value="${esc(st.unit)}" placeholder="e.g. Digital Forensics Unit"></div>
      </div></div>
    ${inventoryCard()}
    <div class="section-title" style="margin:4px 0 10px">Pick lists <span class="faint" style="text-transform:none;letter-spacing:0;font-weight:400">· one per line · used for new entries; old records keep what they say</span></div>
    <div class="grid3">
      ${ta('hashAlgos', 'Hash algorithms', 'MD5, SHA-1 and SHA-256 are checked for the right length. Any other name you add is accepted as typed.')}
      ${ta('acqTypes', 'Acquisition methods', 'Suggested when recording an image: Full File System, Physical, Logical…')}
      ${ta('imageFormats', 'Image formats', 'Raw / DD, E01, AFF4…')}
      ${ta('accessMethods', 'How access was gained', 'Asked for locked phones and encrypted media. Counted on the Stats page.')}
      ${ta('offenses', 'Offense categories', 'The offense pick list on each case, and how Stats groups cases.')}
      ${ta('jurisdictions', 'Jurisdictions', 'Suggested on each case. Ones you type on cases are suggested too.')}
      ${ta('deviceTypes', 'Device types', 'Suggested when adding devices.')}
      ${ta('encryptionTypes', 'Encryption types', 'Suggested when a device is marked encrypted (BitLocker, VeraCrypt…).')}
      ${ta('agencies', 'Outside agencies', 'Agencies you work with often.')}
    </div>
    <div style="margin-top:18px">${backupCard()}</div>
    <div class="card" style="margin-top:18px"><div class="section-title">Data & shortcuts · ${esc(S.meta.app)} v${esc(S.meta.version)}${S.meta.desktop ? ' (desktop app)' : ''}</div>
      <div class="row wrap" style="gap:10px"><span class="muted">Data folder:</span><span class="mono" style="color:var(--text)">${esc(S.meta.dataDir)}</span>
        <button class="btn sm" data-action="open-data-folder">${icon('folder')}Open</button>
        ${S.meta.desktop ? `<button class="btn sm" data-action="change-data-folder">Change…</button>` : ''}</div>
      <div class="muted" style="margin-top:8px">Backups of this folder are made automatically (see <b>Backups</b> above). ${S.meta.desktop ? 'You can move it to an encrypted drive or a backed-up network share with <b>Change…</b>.' : 'To keep it somewhere else, set the <span class="mono">CASETRACKER_DATA</span> environment variable.'}
        Avoid cloud-synced folders (OneDrive, Dropbox) for case data unless your agency approves it.</div>
      <div class="row" style="margin-top:12px;gap:10px"><span class="muted">Lead with</span>
        <div class="seg"><button class="${S.settings.leadNumber !== 'agency' ? 'on' : ''}" data-action="lead-number" data-val="local">Local case #</button><button class="${S.settings.leadNumber === 'agency' ? 'on' : ''}" data-action="lead-number" data-val="agency">Agency case #</button></div>
        <span class="faint">The number shown first on every card, list and the radar.</span></div>
      <div class="row" style="margin-top:12px;gap:10px"><span class="muted">Animations</span>
        <div class="seg"><button class="${localStorage.getItem('motion') !== 'off' ? 'on' : ''}" data-action="motion" data-val="on">On</button><button class="${localStorage.getItem('motion') === 'off' ? 'on' : ''}" data-action="motion" data-val="off">Off</button></div>
        <span class="faint" style="font-size:12px">Radar sweep, background network, glowing effects. Also off automatically if Windows "Animation effects" is off.</span></div>
      <div class="row wrap" style="margin-top:12px;gap:16px"><span><span class="kbd">N</span> New case</span><span><span class="kbd">/</span> Search</span><span><span class="kbd">Esc</span> Close dialog</span><span><span class="kbd">Ctrl</span>+<span class="kbd">Enter</span> Save log entry</span></div>
    </div>`;
}
// inventory rows save when you leave a box; blank new rows aren't saved until they have a name
async function saveInventory() {
  const keep = S.inv.filter((i) => (i.name || '').trim());
  try { S.settings = await api('PUT', 'settings', { inventory: keep.map((i) => ({ ...i, name: i.name.trim(), version: (i.version || '').trim(), maker: (i.maker || '').trim() })) }); }
  catch (e) { toast(`Not saved — ${e.message}`, true); return false; }
  return true;
}

// ---------------------------------------------------------------------------- case detail
function viewCase() {
  const c = S.current; if (!c) return '';
  const ro = isArchived(c);
  const tab = ['details', 'log'].includes(S.route.tab) ? S.route.tab : 'overview';
  const base = ro ? `#/archived/${c.id}` : `#/case/${c.id}`;
  const dis = ro ? 'disabled' : '';
  const [stTxt, stCls] = caseStatus(c);
  const dbox = (key, label, warn = 7) => {
    const d = ro ? null : daysUntil(c[key]); // countdowns mean nothing once a case is closed
    const cls = key === 'receivedDate' ? '' : dueClass(d, warn);
    const cd = d === null ? '' : key === 'receivedDate' ? `<span class="countdown ok">${d === 0 ? 'today' : -d + 'd ago'}</span>` : `<span class="countdown ${cls}">${d < 0 ? `${-d}d past` : rel(d)}</span>`;
    return `<div class="date-chip ${cls === 'ok' ? '' : cls}"><label>${label} ${cd}</label><input type="date" value="${esc(c[key])}" data-field="${key}" data-fk="f-${key}" ${dis}></div>`;
  };
  const devs = c.devices || [];
  const hero = `
  ${ro ? `<div class="readonly-banner">${icon('archive').replace('<svg', '<svg width="18" height="18"')}<span>Archived ${fmtDate((c.archivedAt || '').slice(0, 10), true)} — read-only.${c.disposition ? ' Disposition: ' + esc(c.disposition) : ''}</span>
    <button class="btn sm" data-action="reopen-case">${icon('reopen')}Reopen case</button></div>` : ''}
  ${c.onHold && !ro ? `<div class="readonly-banner">${icon('pause').replace('<svg', '<svg width="18" height="18"')}<span><b>On hold.</b></span>
    <input class="input" style="max-width:420px" placeholder="Reason (waiting on warrant, passcode, lab, DA…)" value="${esc(c.holdReason)}" data-field="holdReason" data-fk="f-holdReason">
    <button class="btn sm" data-action="toggle-hold">${icon('play')}Resume</button></div>` : ''}
  <div class="case-hero hud compact" style="--pc:var(--p-${c.priority});--h:${caseHue(c)}">
    <div class="top">
      <div style="flex:1;min-width:300px">
        <a href="${ro ? '#/archive' : '#/cases'}" class="muted" style="font-size:12.5px;display:inline-flex;align-items:center;gap:3px">${icon('back').replace('<svg', '<svg width="14" height="14"')}${ro ? 'Archive' : 'All cases'}</a>
        <div class="hero-title">${sigil(c, 54, 'hero-sigil')}<div class="hero-id">
          ${leadNo(c) ? `<div class="hero-no">${esc(leadNo(c))} <span class="pill ${stCls}">${stTxt}</span></div>` : `<span class="pill ${stCls}">${stTxt}</span>`}
          <input class="title-input" value="${esc(c.title)}" placeholder="Case name / description" data-field="title" data-fk="f-title" ${dis}></div></div>
        <div class="nums">
          ${c.localCaseNo && leadNo(c) !== c.localCaseNo ? `<span class="tag"><b>Local</b><span class="mono">${esc(c.localCaseNo)}</span></span>` : ''}
          ${c.agencyCaseNo && leadNo(c) !== c.agencyCaseNo ? `<span class="tag"><b>${esc(c.agency || 'Agency')}</b><span class="mono">${esc(c.agencyCaseNo)}</span></span>` : (c.agency ? `<span class="tag"><b>Agency</b>${esc(c.agency)}</span>` : '')}
          ${c.caseAgent ? `<span class="tag"><b>Agent</b>${esc(c.caseAgent)}</span>` : ''}
          ${c.offense ? `<span class="tag">${esc(c.offense)}</span>` : ''}
        </div>
      </div>
      <div class="acts">
        ${ro ? '' : prioSeg('set-priority', c.priority, false)}
        ${ro ? '' : `<button class="btn ${c.pinned ? 'primary' : ''}" title="Pin to top of focus queue" data-action="toggle-pin">${icon('pin')}${c.pinned ? 'Pinned' : 'Pin'}</button>`}
        ${ro || c.onHold ? '' : `<button class="btn" data-action="toggle-hold" title="Put on hold">${icon('pause')}Hold</button>`}
      </div>
    </div>
    ${stageStrip(c)}
    <div class="row wrap hero-foot">
      ${dbox('receivedDate', 'Received')}${dbox('dueDate', 'Due')}${dbox('courtDate', 'Court', 14)}
      <span class="grow"></span>
      <button class="btn sm" data-action="open-folder">${icon('folder')}Case folder</button>
      <button class="btn sm" data-action="summary" title="A clean device-by-device record to write your report from (PDF or Word)">${icon('print')}Case reference</button>
      ${ro ? '' : `<button class="btn sm danger ghost" data-action="delete-case" title="Move to trash">${icon('trash')}</button>
      <button class="btn sm primary" data-action="archive-case">${icon('archive')}Close &amp; archive</button>`}
    </div>
  </div>
  <div class="tabs">
    ${[['overview', 'Devices', activeDevs(c).length + (devs.length !== activeDevs(c).length ? ` / ${devs.length}` : '')], ['details', 'Case details'], ['log', 'Case log', S.log.length]]
      .map(([k, l, n]) => `<a class="tab ${tab === k ? 'on' : ''}" href="${base}/${k}">${l}${n !== undefined ? `<span class="c">${n}</span>` : ''}</a>`).join('')}
  </div>`;

  const body = { overview: caseDevices, details: caseDetails, log: caseLog }[tab];
  return hero + body(c, ro);
}

// how many of this case's devices sit in each stage; click a stage to filter the list
function stageStrip(c) {
  const act = activeDevs(c);
  const rel = (c.devices || []).filter(devReleased).length;
  const f = S.devFilter || 'active';
  return `<div class="sstrip">${S.meta.stages.map((st, i) => {
    const ds = act.filter((d) => devStage(d) === st.key);
    return `<button class="ss ${ds.length ? 'has' : ''} ${f === 'st:' + st.key ? 'on' : ''} st-${st.key}" data-action="dev-filter" data-val="${f === 'st:' + st.key ? 'active' : 'st:' + st.key}">
      <div class="ss-n">${ds.length}</div><div class="ss-l">${esc(st.label)}</div>
      <div class="ss-items">${ds.slice(0, 5).map((d) => `<span>${esc(d.item ? '#' + d.item : devName(d))}</span>`).join('')}${ds.length > 5 ? `<span>+${ds.length - 5}</span>` : ''}</div></button>`;
  }).join('<i class="ss-arrow"></i>')}
    <button class="ss rel ${rel ? 'has' : ''} ${f === 'released' ? 'on' : ''}" data-action="dev-filter" data-val="${f === 'released' ? 'active' : 'released'}"><div class="ss-n">${rel}</div><div class="ss-l">Released</div><div class="ss-items"></div></button>
  </div>`;
}

function caseDetails(c, ro) {
  const dis = ro ? 'disabled' : '';
  const f = (key, label, ph = '', list = '') => `<div class="field"><label>${label}</label><input class="input" value="${esc(c[key])}" placeholder="${esc(ph)}" data-field="${key}" data-fk="f-${key}" ${list ? `list="${list}"` : ''} ${dis}></div>`;
  const devTools = [...new Set((c.devices || []).flatMap(devToolTexts))].filter((t) => !(c.tools || []).includes(t));
  const offenses = S.settings.offenses || [];
  const offOpts = (c.offense && !offenses.includes(c.offense) ? [c.offense] : []).concat(offenses);
  return `<div class="case-grid">
    <div style="display:flex;flex-direction:column;gap:18px;min-width:0">
      <div class="card"><div class="card-head"><h3>Case Information</h3></div>
        <div class="grid2">
          ${f('localCaseNo', 'Local case #', 'Your agency #')}${f('labRequestNo', 'Lab request #', 'Optional')}
          ${f('agency', 'Outside agency', 'Requesting agency', 'dl-agencies')}${f('agencyCaseNo', 'Agency case #', "Their case / report #")}
          ${f('caseAgent', 'Case agent / requestor', 'Name')}${f('agentContact', 'Agent contact', 'Phone / email')}
          <div class="field"><label>Offense / case type</label><select class="input" data-field="offense" ${dis}><option value="">—</option>
            ${offOpts.map((o) => `<option ${c.offense === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></div>
          ${f('jurisdiction', 'Jurisdiction', 'Where the crime / investigation originated', 'dl-juris')}
          <div class="field span2"><label>Suspect(s)</label>${chipsInput('suspects', c.suspects, '', ro, 'Name + Enter')}</div>
          <div class="field span2"><label>Tags</label>${chipsInput('tags', c.tags, 'dl-tags', ro, 'Add tag + Enter')}</div>
          <div class="field"><label>Legal authority</label><select class="input" data-field="legalAuthority" ${dis}><option value="">—</option>
            ${S.meta.legalTypes.map((t) => `<option ${c.legalAuthority === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></div>
          ${f('authorityRef', 'Warrant # / reference', 'Warrant #, signing judge, consent form…')}
        </div></div>
      <div class="card"><div class="card-head"><h3>Tools Used</h3><span class="hint">Tools recorded on images and history entries roll up here, with versions.</span></div>
        ${chipsInput('tools', c.tools, 'dl-tools', ro, 'Add tool + Enter')}
        ${devTools.length ? `<div class="row wrap" style="margin-top:10px;gap:6px"><span class="muted" style="font-size:12px">From devices:</span>${[...new Set(devTools)].map((t) => `<span class="pill accent">${esc(t)}</span>`).join('')}</div>` : ''}
      </div>
    </div>
    <div style="display:flex;flex-direction:column;gap:18px;min-width:0">
      <div class="card notes-card"><div class="card-head"><h3>Working Notes</h3><span class="tag-scratch">${icon('note')}Scratchpad · not in the case log</span></div>
        <textarea class="input" rows="10" data-field="notes" data-fk="f-notes" placeholder="What the prosecutor / agent needs, keywords, passcodes tried, timeline notes…" ${dis}>${esc(c.notes)}</textarea>
        <div class="notes-foot"><span>Editable and erasable at any time. Not timestamped, and not part of the record. Anything that belongs in the record goes in the log.</span>
          ${ro ? '' : `<button class="btn sm" data-action="notes-to-log" title="Copies the selected text (or all of it) into a permanent log entry">${icon('note')}Add to log…</button>`}</div></div>
      <div class="card"><div class="card-head"><h3>Case Log</h3><span class="tag-perm">${icon('lock')}Permanent</span><span class="right"><a class="btn sm ghost" href="#/${ro ? 'archived' : 'case'}/${c.id}/log">Full log →</a></span></div>
        ${ro ? '' : noteComposer(true)}
        ${S.log.slice(-6).reverse().map((l) => `<div style="padding:6px 0;border-bottom:1px solid var(--border);font-size:13px">
          <div class="${l.type === 'note' ? '' : 'muted'}" style="white-space:pre-wrap;overflow-wrap:anywhere">${l.type === 'note' ? '📝 ' : ''}${esc(l.text)}</div>
          <div class="faint" style="font-size:11.5px">${fmtTs(l.ts)}</div></div>`).join('')}</div>
    </div>
  </div>`;
}

function noteComposer(compact) {
  return `<form data-form="add-note" style="margin-bottom:12px">
    <textarea class="input" name="text" rows="${compact ? 2 : 3}" placeholder="Add a permanent log entry… (Ctrl+Enter to save)" data-fk="note${compact ? '-c' : ''}" style="min-height:${compact ? 56 : 80}px"></textarea>
    <div class="row" style="margin-top:6px"><span class="faint" style="font-size:12px">${compact ? 'Timestamped and permanent.' : 'Log entries are timestamped and permanent. They can\'t be edited or deleted, so to fix a mistake, add a correction entry.'}</span><span class="grow"></span>
    <button class="btn sm primary" type="submit">${icon('note')}Add entry</button></div></form>`;
}

// ---- devices: the heart of a case
function devSortKey(c, d) {
  const q = devQItem(c, d, 0);
  return [d.notRequested ? 2 : devReleased(d) ? 1 : 0, q.due !== null && q.due < 0 ? 0 : 1, d.bench ? 0 : 1, q.due ?? 9999, -stageIdx(devStage(d)), -(PRIO_W[devPrio(c, d)] ?? 30), String(d.item || '').padStart(6, '0')];
}
const cmpKeys = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1; return 0; };
// item, model, serial, owner, access, image files / hashes / tools, to-dos: what you'd search a device by
const devHay = (d) => [d.item, d.type, d.makeModel, d.serial, d.owner, d.access, d.accessNote, ...devToolTexts(d),
  ...(d.images || []).flatMap((im) => [im.file, im.format, im.method, ...(im.hashes || []).map((h) => h.value)]), ...devTasks(d).map((t) => t.text)].join(' ');
function devMatches(d, q) {
  if (!q) return true;
  return devHay(d).toLowerCase().includes(q);
}
function caseDevices(c, ro) {
  const devs = c.devices || [];
  const f = S.devFilter || 'active', q = (S.devQ || '').trim().toLowerCase();
  const groups = {
    active: devActive,
    bench: (d) => devActive(d) && d.bench,
    released: devReleased,
    notreq: (d) => !!d.notRequested,
    all: () => true,
  };
  const pick = f.startsWith('st:') ? (d) => devActive(d) && devStage(d) === f.slice(3) : groups[f] || groups.active;
  const n = Object.fromEntries(Object.entries(groups).map(([k, fn]) => [k, devs.filter(fn).length]));
  const list = devs.filter(pick).filter((d) => devMatches(d, q)).sort((a, b) => cmpKeys(devSortKey(c, a), devSortKey(c, b)));
  const segs = [['active', 'Working'], ['bench', '⚡ On bench'], ['notreq', 'Not requested'], ['released', 'Released'], ['all', 'All']];
  const head = `<div class="dv-head">
      <div class="seg">${segs.map(([k, l]) => `<button class="${f === k ? 'on' : ''}" data-action="dev-filter" data-val="${k}">${l}<span class="c">${n[k]}</span></button>`).join('')}</div>
      ${f.startsWith('st:') ? `<span class="pill accent">${esc(stageLabel(f.slice(3)))} <span style="cursor:pointer" data-action="dev-filter" data-val="active">✕</span></span>` : ''}
      <div class="dv-search">${icon('search')}<input class="input" placeholder="Find item #, model, serial…" value="${esc(S.devQ || '')}" data-devq data-fk="devq"></div>
      <span class="grow"></span>
      ${ro ? '' : `<button class="btn primary" data-action="add-device">${icon('plus')}Add device</button>`}</div>`;
  if (!devs.length) return head + `<div class="card empty" style="padding:50px"><div class="big">📱</div>No devices logged yet.${ro ? '' : `<div style="margin-top:14px"><button class="btn primary" data-action="add-device">${icon('plus')}Add the first device</button></div>`}</div>`;
  const nrHint = f === 'active' && n.notreq ? `<div class="dv-nr" data-action="dev-filter" data-val="notreq">${n.notreq} device${n.notreq > 1 ? 's' : ''} not requested for exam — kept here, off your queue. <b>Show →</b></div>` : '';
  const empty = { active: n.notreq ? 'Nothing being worked. Request a device for exam to start it.' : 'Every device is released.', bench: 'Nothing on your bench. Tap ⚡ on a device you are working.', notreq: 'All devices are requested for exam.', released: 'No devices released yet.' }[f] || 'No devices match.';
  return head + `<div class="dv-list">${list.map((d) => devRow(c, d, ro)).join('') || `<div class="empty" style="padding:30px">${q ? 'No devices match.' : empty}</div>`}</div>` + nrHint;
}
function devRow(c, d, ro) {
  const open = S.devOpen === d.id;
  const pr = devPrio(c, d), st = devStage(d);
  const dd = daysUntil(d.due), act = devActive(d);
  const todo = sortTasks(devOpenTasks(d))[0];
  const last = (d.milestones || []).slice(-1)[0];
  let mid;
  if (d.notRequested) mid = `<span class="faint">Not requested for exam</span>`;
  else if (devReleased(d)) mid = `<span class="ok-t">✓ ${esc(last ? msText(last, d) : 'Released')}</span>`;
  else mid = `<span class="faint">Next</span> ${esc(STAGE_NEXT[st].short)}${todo ? ` <span class="muted">· ${todo.flag ? '⚑ ' : ''}${esc(todo.text)}</span>` : ''}`;
  return `<div class="dv ${open ? 'open' : ''} ${d.bench && act ? 'bench' : ''} ${act ? '' : 'finished'}" style="--pc:var(--p-${pr})">
    <div class="dv-row" data-action="dev-expand" data-dev="${d.id}">
      ${act ? `<button class="dv-bench ${d.bench ? 'on' : ''}" ${ro ? 'disabled' : `data-action="dev-bench" data-dev="${d.id}"`} title="${d.bench ? 'On my bench — click to take off' : 'Put on my bench (working on it now)'}">⚡</button>` : '<span></span>'}
      <span class="dv-ico">${icon(deviceIcon(d.type))}</span>
      <div class="dv-id"><b>${esc(devName(d))}${isEncrypted(d.encryption) ? ` <span class="enc-ic" title="${esc(encText(d))}">🔒</span>` : ''}</b><span>${esc(devDesc(d) || d.type || '')}</span></div>
      <div class="dv-stage">${devPipe(d)}${devStPill(d)}</div>
      <div class="dv-next">${mid}</div>
      <div class="dv-due">${dd !== null && act ? `<span class="pill ${dueClass(dd, 3)}">Due ${dd < 0 ? `${-dd}d ago` : rel(dd)}</span>` : ''}</div>
      <span class="pill p-${pr} dv-pr"><span class="dot"></span>${esc(prioLabel(pr))}</span>
      <div class="dv-act">${ro ? '' : d.notRequested ? `<button class="btn sm" data-action="dev-request" data-dev="${d.id}">Request for exam</button>` : act ? msBtn(c, d, 'sm primary') : ''}</div>
      <span class="dv-chev">${open ? '▾' : '▸'}</span>
    </div>
    ${open ? devBody(c, d, ro) : ''}
  </div>`;
}
// one image record: what it was made from, with what, through which write blocker, and its hashes
function imgCard(d, im, lvl, ro) {
  const src = imgSource(im, d);
  const meta = [toolText(im.tool), im.method, im.format, sizeText(im)].filter(Boolean).map(esc).join(' <span class="faint">·</span> ');
  return `<div class="img-card" style="--lvl:${lvl}" ${ro ? '' : `data-action="image-edit" data-dev="${d.id}" data-img="${im.id}" title="Click to view or correct"`}>
    <div class="img-top"><b>${esc(imgName(im))}</b>${src ? `<span class="pill">${esc(src)}</span>` : '<span class="pill accent">from device</span>'}
      ${im.verified ? '<span class="pill ok">✓ verified</span>' : ''}<span class="grow"></span><span class="faint" style="font-size:11.5px">${esc(fmtAt(im.at))}</span></div>
    ${meta ? `<div class="img-meta">${meta}</div>` : ''}
    ${im.writeBlocker ? `<div class="img-meta faint">Write blocker: ${esc(toolText(im.writeBlocker))}</div>` : ''}
    ${im.file ? `<div class="img-meta mono">${esc(im.file)}</div>` : ''}
    ${(im.hashes || []).map((h) => `<div class="img-hash"><span>${esc(h.algo || 'Hash')}</span><code>${esc(h.value)}</code></div>`).join('')}
    ${im.note ? `<div class="img-meta muted">${esc(im.note)}</div>` : ''}
  </div>`;
}
function devBody(c, d, ro) {
  const dis = ro ? 'disabled' : '';
  const ot = sortTasks(devOpenTasks(d));
  const doneT = devTasks(d).filter((t) => t.done).map((t) => ({ ...t, _dev: d.id })).sort((a, b) => (b.completedAt || '').localeCompare(a.completedAt || ''));
  const ms = (d.milestones || []).slice().reverse();
  const kv = [['Serial/IMEI', d.serial], ['Owner/source', d.owner], ['Lock state', isMobile(d.type) && d.lockState !== 'Unknown' ? d.lockState : ''], ['Encryption', encText(d)], ['Access', accessText(d)], ['Capacity', d.storage], ['Tools', devToolTexts(d).join(', ')]]
    .filter(([, v]) => v).map(([k, v]) => `<span>${k}</span><span class="${k === 'Serial/IMEI' ? 'mono' : ''}">${esc(v)}</span>`).join('');
  const chain = imageChain(d);
  const imgBlock = `<div class="section-title" style="margin-top:14px">Images &amp; hashes${chain.length ? ` <span class="faint" style="text-transform:none;letter-spacing:0;font-weight:400">· ${chain.length}</span>` : ''}</div>
      ${chain.map(({ im, lvl }) => imgCard(d, im, lvl, ro)).join('') || `<div class="faint" style="font-size:13px;padding:2px 0 6px">No images recorded.${ro ? '' : ' They are added when you mark the device imaged, or with the button below.'}</div>`}
      ${ro ? '' : `<button class="btn sm ghost" data-action="image-add" data-dev="${d.id}" style="margin-top:4px">${icon('plus')}Add image</button>`}`;
  return `<div class="dv-body">
    <div class="dv-tasks">
      <div class="section-title">History</div>
      <div class="ms-list">${ms.map((m) => `<div class="ms"><i class="st-${m.stage === 'move' ? 'nr' : m.stage}"></i><div style="flex:1;min-width:0"><div>${esc(msText(m, d))}</div><div class="faint">${esc(fmtAt(m.at))}</div></div>
          ${ro ? '' : `<button class="ms-edit" data-action="ms-edit" data-dev="${d.id}" data-ms="${m.id}" title="Correct this entry (the device stays where it is)">${icon('edit')}</button>`}</div>`).join('')
        || `<div class="faint" style="font-size:13px;padding:2px 0 8px">Nothing logged yet.${devActive(d) && !ro ? ` Press <b>${esc(STAGE_NEXT[devStage(d)].btn)}</b> when it's done.` : ''}</div>`}</div>
      ${imgBlock}
      <div class="section-title" style="margin-top:14px">Notes &amp; to-dos <span class="faint" style="text-transform:none;letter-spacing:0;font-weight:400">— optional, not logged</span></div>
      ${ro ? '' : `<form class="row" style="gap:6px;margin-bottom:8px" data-form="add-task" data-dev="${d.id}">
        <input class="input" name="text" placeholder="e.g. Get passcode from detective…" data-fk="dt-${d.id}" required>
        <input class="input" type="date" name="due" style="width:150px" title="Due date (optional)">
        <button class="btn primary" type="submit">${icon('plus')}</button></form>`}
      ${ot.map((t) => taskRow(t, c, false, ro, false)).join('')}
      ${doneT.length ? `<div class="faint" style="font-size:12px;margin:8px 0 2px">Done · ${doneT.length}</div>${doneT.map((t) => taskRow(t, c, false, ro, false)).join('')}` : ''}
    </div>
    <div class="dv-side">
      <div class="field"><label>Priority</label><div class="seg prio">${S.meta.priorities.map((p) => `<button class="p-${p.key} ${devPrio(c, d) === p.key ? 'on' : ''}" ${ro ? 'disabled' : `data-action="dev-prio" data-dev="${d.id}" data-val="${p.key}"`}>${esc(p.label)}</button>`).join('')}</div>
        ${!d.priority ? '<span class="faint" style="font-size:11.5px">Following the case priority</span>' : ''}</div>
      <div class="grid2" style="gap:10px">
        <div class="field"><label>Device due date</label><input class="input" type="date" value="${esc(d.due || '')}" data-devfield="due" data-dev="${d.id}" data-fk="dd-${d.id}" ${dis}></div>
        <div class="field"><label>Stage</label><select class="input" data-devstage data-dev="${d.id}" ${dis || (d.notRequested ? 'disabled' : '')}>${S.meta.stages.concat([{ key: 'released', label: 'Released' }]).map((o) => `<option value="${o.key}" ${devStage(d) === o.key ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></div>
      </div>
      ${kv ? `<div class="kv" style="margin-top:4px">${kv}</div>` : ''}
      ${d.notes ? `<div class="muted" style="font-size:12.5px;margin-top:8px;white-space:pre-wrap">${esc(d.notes)}</div>` : ''}
      <div class="row wrap" style="margin-top:12px;gap:8px">
        <button class="btn sm" data-action="edit-device" data-dev="${d.id}">${icon('edit')}${ro ? 'View details' : 'Edit details'}</button>
        ${ro ? '' : `<button class="btn sm ghost" data-action="dev-request" data-dev="${d.id}">${d.notRequested ? 'Request for exam' : 'Mark not requested'}</button>`}
      </div>
    </div>
  </div>`;
}

function caseLog(c, ro) {
  const f = S.logFilter;
  const items = S.log.filter((l) => f === 'all' || (f === 'note' ? l.type === 'note' : l.type !== 'note')).slice().reverse();
  let out = `<div class="card" style="max-width:1000px">
    <div class="card-head" style="margin-bottom:10px"><h3>Case Log</h3><span class="tag-perm">${icon('lock')}Permanent record</span></div>
    ${ro ? '' : noteComposer(false)}
    <div class="row" style="margin:6px 0 4px"><div class="seg">
      ${[['all', 'Everything'], ['note', 'My entries'], ['system', 'Changes']].map(([k, l]) => `<button class="${f === k ? 'on' : ''}" data-action="log-filter" data-val="${k}">${l}</button>`).join('')}
    </div><span class="grow"></span><span class="muted" style="font-size:12.5px">${items.length} entr${items.length === 1 ? 'y' : 'ies'} · stored in log.jsonl</span></div>
    <div class="log">`;
  let lastDay = '';
  for (const l of items) {
    const d = new Date(l.ts);
    const day = isNaN(d) ? '' : d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
    if (day !== lastDay) { out += `<div class="log-day">${day}</div>`; lastDay = day; }
    out += `<div class="log-item ${l.type === 'note' ? 'note' : ''}">
      <div class="ts">${isNaN(d) ? '' : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</div>
      <div class="dt"><i></i></div>
      <div><div class="tx">${esc(l.text)}</div>${l.by ? `<div class="by">${esc(l.by)}</div>` : ''}</div></div>`;
  }
  if (!items.length) out += '<div class="empty">Nothing here yet.</div>';
  return out + '</div></div>';
}

// ============================================================================ mutations
async function saveCase(id, patch) {
  try {
    const r = await api('PUT', 'cases/' + id, patch);
    const i = S.cases.findIndex((x) => x.id === id);
    if (i >= 0) S.cases[i] = r.case;
    if (S.current && S.current.id === id) { S.current = r.case; S.log.push(...r.newLog); }
    render();
    return r.case;
  } catch (e) {
    // never let a failed save look like it worked: say so plainly and return null so callers skip their success message
    toast(`Not saved — ${e.message}`, true); render();
    return null;
  }
}
function getCase(id) { return (S.current && S.current.id === id) ? S.current : S.cases.find((c) => c.id === id); }
async function mutateTasks(caseId, fn, devId) {
  const c = getCase(caseId); if (!c) return;
  if (devId) {
    const devices = clone(c.devices || []), d = devices.find((x) => x.id === devId); if (!d) return;
    d.tasks = d.tasks || []; fn(d.tasks);
    return saveCase(caseId, { devices });
  }
  const tasks = clone(c.tasks || []);
  fn(tasks);
  return saveCase(caseId, { tasks });
}
const taskList = (c, devId) => (devId ? devTasks(findDev(c, devId) || {}) : c.tasks || []);
async function saveDevice(c, devId, patch) {
  const devices = clone(c.devices || []), d = devices.find((x) => x.id === devId); if (!d) return;
  Object.assign(d, patch);
  return saveCase(c.id, { devices });
}

// ---------------------------------------------------------------------------- modals
function openModal({ title, body, foot, size = '', onSubmit, state, onCancel }) {
  S.modal = { onSubmit, state: state || {}, onCancel };
  $('#modalRoot').innerHTML = `<div class="modal-bg" data-action="modal-bg"><form class="modal ${size}" data-form="modal" autocomplete="off">
    <div class="modal-head"><h2>${title}</h2><span class="grow"></span><button type="button" class="btn icon ghost" data-action="close-modal">${icon('x')}</button></div>
    <div class="modal-body">${body}</div>
    <div class="modal-foot">${foot || `<button type="button" class="btn" data-action="close-modal">Cancel</button><button type="submit" class="btn primary">Save</button>`}</div>
  </form>${datalists()}</div>`;
  const first = $('#modalRoot [autofocus]') || $$('#modalRoot .modal-body input, #modalRoot .modal-body textarea').find((x) => x.offsetParent !== null && !x.disabled);
  if (first) setTimeout(() => first.focus(), 30);
}
function closeModal() { $('#modalRoot').innerHTML = ''; S.modal = null; }
function confirmModal(title, msg, okLabel = 'Confirm', danger = false) {
  return new Promise((resolve) => {
    openModal({
      title, size: 'sm', body: `<div>${msg}</div>`,
      foot: `<button type="button" class="btn" data-action="close-modal">Cancel</button><button type="submit" class="btn ${danger ? 'danger' : 'primary'}">${okLabel}</button>`,
      onSubmit: () => { closeModal(); resolve(true); },
    });
    S.modal.onCancel = () => resolve(false);
  });
}
function renderModalChips(key) {
  const host = $(`#modalRoot [data-chips="${key}"]`); if (!host) return;
  const list = host.querySelector('input').getAttribute('list');
  host.outerHTML = chipsInput(key, S.modal.state[key], list, false, 'Add + Enter');
  const inp = $(`#modalRoot [data-chips="${key}"] input`); if (inp) inp.focus();
}

function newCaseModal() {
  const pr = S.meta.priorities.map((p) => `<label class="pill p-${p.key}" style="cursor:pointer;padding:5px 12px"><input type="radio" name="priority" value="${p.key}" ${p.key === 'medium' ? 'checked' : ''} style="margin:0 4px 0 0;accent-color:var(--p-${p.key})">${esc(p.label)}</label>`).join(' ');
  openModal({
    title: 'New Case',
    body: `<div class="grid2">
      <div class="field"><label>Local case #</label><input class="input mono" name="localCaseNo" ${S.settings && S.settings.leadNumber === 'agency' ? '' : 'autofocus'} placeholder="e.g. 26-004417"></div>
      <div class="field"><label>Agency case #</label><input class="input mono" name="agencyCaseNo" ${S.settings && S.settings.leadNumber === 'agency' ? 'autofocus' : ''}></div>
      <div class="field"><label>Outside agency</label><input class="input" name="agency" list="dl-agencies"></div>
      <div class="field"><label>Offense / case type</label><select class="input" name="offense"><option value="">—</option>${(S.settings.offenses || []).map((o) => `<option>${esc(o)}</option>`).join('')}</select></div>
      <div class="field"><label>Jurisdiction</label><input class="input" name="jurisdiction" list="dl-juris" placeholder="Where it originated"></div>
      <div class="field"><label>Suspect(s)</label><input class="input" name="suspects" placeholder="Separate several with ;"></div>
      <div class="field span2"><label>Case name / description</label><input class="input" name="title" placeholder="e.g. Doe – Child Exploitation  (shown next to the case #)"></div>
      <div class="field"><label>Case agent / requestor</label><input class="input" name="caseAgent"></div>
      <div class="field"><label>Agent contact</label><input class="input" name="agentContact"></div>
      <div class="field span2"><label>Priority</label><div class="row wrap" style="gap:6px">${pr}</div></div>
      <div class="field"><label>Received</label><input class="input" type="date" name="receivedDate" value="${isoDay(todayD())}"></div>
      <div class="field"><label>Due date</label><input class="input" type="date" name="dueDate"></div>
      <div class="field"><label>Legal authority</label><select class="input" name="legalAuthority"><option value="">—</option>${S.meta.legalTypes.map((t) => `<option>${esc(t)}</option>`).join('')}</select></div>
      <div class="field"><label>Warrant # / reference</label><input class="input" name="authorityRef"></div>
    </div>
    <div class="faint" style="font-size:12.5px;margin-top:12px">Next you'll add the devices. Each one is worked and logged on its own.</div>`,
    foot: `<button type="button" class="btn" data-action="close-modal">Cancel</button><button type="submit" class="btn primary">${icon('plus')}Create case</button>`,
    onSubmit: async (fd) => {
      const data = Object.fromEntries(fd.entries());
      data.suspects = String(data.suspects || '').split(';').map((x) => x.trim()).filter(Boolean);
      if (!data.title && !data.localCaseNo && !data.agencyCaseNo) { toast('Give it at least a title or a case number.', true); return; }
      const c = await api('POST', 'cases', data);
      closeModal();
      S.cases.push(c);
      toast('Case created');
      location.hash = `#/case/${c.id}/overview`;
      setTimeout(() => deviceModal(null), 350);
    },
  });
}

function deviceModal(devId, carry) {
  const c = S.current; const ro = isArchived(c);
  const d = devId ? clone((c.devices || []).find((x) => x.id === devId)) : { id: uid(), stage: 'intake', tasks: [], milestones: [], images: [], lockState: 'Unknown', ...(carry || {}) };
  if (!d) return;
  const v = (k) => esc(d[k] || '');
  const dis = ro ? 'disabled' : '';
  const sel = (name, opts, cur) => `<select class="input" name="${name}" ${dis}>${opts.map((o) => typeof o === 'string' ? `<option ${cur === o ? 'selected' : ''}>${esc(o)}</option>` : `<option value="${o.key}" ${cur === o.key ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
  const nums = (c.devices || []).map((x) => parseInt(x.item, 10)).filter((x) => !isNaN(x));
  const nextItem = nums.length ? Math.max(...nums) + 1 : 1;
  openModal({
    title: devId ? `Device — ${esc(devName(d))}` : 'Add Device',
    body: `<div class="grid3">
      <div class="field"><label>Evidence item #</label><input class="input" name="item" value="${devId ? v('item') : nextItem}" ${dis} autofocus></div>
      <div class="field"><label>Device type</label><input class="input" name="type" value="${v('type')}" list="dl-devtypes" ${dis} placeholder="Mobile Phone…"></div>
      <div class="field"><label>Make / model</label><input class="input" name="makeModel" value="${v('makeModel')}" ${dis} placeholder="Apple iPhone 15 Pro"></div>
      <div class="field"><label>Serial / IMEI</label><input class="input mono" name="serial" value="${v('serial')}" ${dis}></div>
      <div class="field"><label>Owner / source</label><input class="input" name="owner" value="${v('owner')}" ${dis} placeholder="Suspect, victim, location…"></div>
      <div class="field"><label>Capacity</label><input class="input" name="storage" value="${v('storage')}" ${dis} placeholder="256 GB"></div>
      <div class="field" data-lockfield ${d.type && !isMobile(d.type) ? 'hidden' : ''}><label>Lock state <span class="faint" style="text-transform:none;letter-spacing:0">(phone / tablet)</span></label>${sel('lockState', S.meta.lockStates, d.lockState)}</div>
      <div class="field"><label>Encryption <span class="faint" style="text-transform:none;letter-spacing:0">(key = password / recovery key)</span></label>${sel('encryption', S.meta.encStates, d.encryption || 'Unknown')}</div>
      <div class="field" data-encfield ${isEncrypted(d.encryption) ? '' : 'hidden'}><label>Encryption type / software</label><input class="input" name="encType" value="${v('encType')}" list="dl-enc" ${dis} placeholder="BitLocker, VeraCrypt, FileVault…"></div>
      <div class="field"><label>Priority</label>${sel('priority', [{ key: '', label: `Same as case (${prioLabel(c.priority)})` }].concat(S.meta.priorities), d.priority || '')}</div>
      <div class="field"><label>Device due date</label><input class="input" type="date" name="due" value="${v('due')}" ${dis}></div>
      <div class="field" data-accfield ${needsAccess(d.type, d.lockState, d.encryption) ? '' : 'hidden'}><label>How access was gained</label>${sel('access', [''].concat(accessOpts(d.access)), d.access || '')}</div>
      <div class="field span2" data-accfield ${needsAccess(d.type, d.lockState, d.encryption) ? '' : 'hidden'}><label>Access detail <span class="faint" style="text-transform:none;letter-spacing:0">(optional)</span></label><input class="input" name="accessNote" value="${v('accessNote')}" ${dis} placeholder="e.g. 6-digit passcode from suspect · GrayKey BFU brute force, 3 days · recovery key from Microsoft account"></div>
      <div class="field span3"><label>Notes</label><textarea class="input" name="notes" rows="2" ${dis} placeholder="Condition, damage, SIM/SD present, passcode attempts…">${v('notes')}</textarea></div>
      ${devId ? '' : `<label class="span3 row" style="gap:8px;cursor:pointer"><input type="checkbox" name="requested" ${d.notRequested ? '' : 'checked'} style="accent-color:var(--accent)"> <span><b>Requested for exam</b> <span class="muted">— untick for items you're holding but not examining (kept in the case, off your queue)</span></span></label>`}
    </div>`,
    foot: ro ? `<button type="button" class="btn" data-action="close-modal">Close</button>` :
      `${devId ? `<button type="button" class="btn danger ghost" data-action="delete-device" data-dev="${d.id}" style="margin-right:auto">${icon('trash')}Remove device</button>` : ''}
       <button type="button" class="btn" data-action="close-modal">Cancel</button>
       ${devId ? '' : `<button type="submit" class="btn" name="again" value="1">Save &amp; add another</button>`}
       <button type="submit" class="btn primary">${devId ? 'Save device' : 'Add device'}</button>`,
    onSubmit: async (fd, again) => {
      if (ro) return closeModal();
      const data = Object.fromEntries(fd.entries());
      const requested = !!data.requested; delete data.requested;
      const nd = { ...d, ...data };
      if (!isEncrypted(nd.encryption)) nd.encType = '';
      if (!needsAccess(nd.type, nd.lockState, nd.encryption)) { nd.access = ''; nd.accessNote = ''; }
      if (!devId && !isMobile(nd.type) && nd.lockState === 'Unknown') nd.lockState = 'Not applicable';
      if (!devId) nd.notRequested = !requested;
      const devices = clone(c.devices || []);
      const i = devices.findIndex((x) => x.id === nd.id);
      if (i >= 0) devices[i] = nd; else { devices.push(nd); if (!again) S.devOpen = nd.id; }
      if (!await saveCase(c.id, { devices })) return; // keep the dialog open so nothing typed is lost
      closeModal();
      toast(devId ? 'Device updated' : `${devName(nd)} added`);
      // keep the type / owner / priority for the next one: handy when logging a stack of items
      if (again) deviceModal(null, { type: nd.type, owner: nd.owner, priority: nd.priority, notRequested: nd.notRequested });
    },
  });
}

// completing a device's current stage: one dialog, one clean log line
const accessOpts = (cur) => { const a = S.settings.accessMethods || []; return cur && !a.includes(cur) ? [cur, ...a] : a; };
const nowLocal = () => { const n = new Date(); n.setMinutes(n.getMinutes() - n.getTimezoneOffset()); return n.toISOString().slice(0, 16); };
function milestoneModal(caseId, devId) {
  const c = getCase(caseId), d = c && findDev(c, devId); if (!d || !devActive(d)) return;
  const st = devStage(d), cfg = STAGE_NEXT[st], to = nextStageKey(st);
  const im = st === 'acquisition' ? blankImage(d) : null;
  const fieldsBy = {
    acquisition: im && `<div class="field span2"><div class="ms-sub">${esc(imgName(im))} <span class="faint">· add more images (e.g. a working E01 made from this one) afterwards from the device's Images list</span></div>${imageFields(d, im, false)}</div>`,
    processing: `<div class="field span2"><label>Processed with</label>${toolsField([])}</div>`,
    analysis: `<div class="field span2"><label>Analyzed with</label>${toolsField([])}</div>`,
    reporting: `<div class="field span2"><label>Provided to</label><input class="input" name="to" value="${esc(c.caseAgent || '')}" placeholder="Detective / prosecutor" autofocus></div>`,
    return: `<div class="field span2"><label>How</label><div class="row" style="gap:16px">
        <label class="row" style="gap:6px;cursor:pointer"><input type="radio" name="method" value="returned" checked> Returned to…</label>
        <label class="row" style="gap:6px;cursor:pointer"><input type="radio" name="method" value="booked"> Booked into property</label></div></div>
      <div class="field span2"><label>To whom / where</label><input class="input" name="to" value="${esc(c.caseAgent || '')}" placeholder="Det. Park · or property locker / bag #" autofocus></div>`,
  };
  openModal({
    title: `${esc(cfg.verb)} — ${esc(devName(d))}`, size: st === 'acquisition' ? '' : 'sm',
    body: `<div class="ms-head">${icon(deviceIcon(d.type))}<div><b>${esc(devDesc(d) || d.type || devName(d))}</b><div class="muted" style="font-size:12px">${caseLabel(c, 'sm')}</div></div>
        <span class="grow"></span><span class="ms-move">${devStPill(d)} → <span class="pill stp st-${to}">${esc(stageLabel(to))}</span></span></div>
      <div class="grid2" style="margin-top:12px">
        ${fieldsBy[st] || ''}
        <div class="field span2"><label>Date &amp; time</label><input class="input" type="datetime-local" name="at" value="${nowLocal()}" required ${fieldsBy[st] ? '' : 'autofocus'}></div>
        <div class="field span2"><label>Note (optional)</label><input class="input" name="note" placeholder="${st === 'analysis' ? 'e.g. Chats & photos tagged; parsed data exported' : 'Anything worth noting'}"></div>
      </div>
      <div class="faint" style="font-size:12px;margin-top:10px">Writes one line to the case log.</div>`,
    foot: `<button type="button" class="btn" data-action="close-modal">Cancel</button><button type="submit" class="btn primary">${icon('check')}${esc(cfg.btn)}</button>`,
    onSubmit: async (fd) => {
      const s = (k) => String(fd.get(k) || '').trim();
      const added = [], m = { id: uid(), stage: st, at: s('at'), note: s('note') };
      const patch = { stage: to };
      if (st === 'acquisition') {
        const nim = readImage(fd, { ...im, at: s('at') }, added);
        if (!imageEmpty(nim)) { patch.images = [...(d.images || []), nim]; m.images = [nim.id]; }
      }
      if (st === 'processing' || st === 'analysis') { const tools = readTools(fd, [], added); if (tools.length) m.tools = tools; }
      if (st === 'reporting' || st === 'return') { if (s('to')) m.to = s('to'); }
      if (st === 'return') m.method = s('method') || 'returned';
      if (!m.note) delete m.note;
      patch.milestones = [...(d.milestones || []), m];
      if (to === 'released') patch.bench = false;
      if (st === 'intake' && !d.bench && !activeDevs(c).some((x) => x.bench)) patch.bench = true; // starting work = it's on your bench
      if (!await saveDevice(c, d.id, patch)) return;
      await addToInventory(added);
      closeModal();
      toast(`✓ ${devName(d)} — ${cfg.verb.toLowerCase()}${to === 'released' ? '' : ` · now in ${stageLabel(to)}`}`);
    },
  });
}
function moveModal(caseId, devId, target) {
  const c = getCase(caseId), d = c && findDev(c, devId); if (!d) return;
  openModal({
    title: `Move ${esc(devName(d))}`, size: 'sm',
    body: `<div class="ms-head">${icon(deviceIcon(d.type))}<div><b>${esc(devDesc(d) || d.type || devName(d))}</b><div class="muted" style="font-size:12px">${caseLabel(c, 'sm')}</div></div></div>
      <div class="grid2" style="margin-top:12px">
        <div class="field span2"><label>Move from ${esc(devStageLabel(d))} to</label><select class="input" name="to">${S.meta.stages.concat([{ key: 'released', label: 'Released' }]).map((o) => `<option value="${o.key}" ${o.key === target ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></div>
        <div class="field span2"><label>Date &amp; time</label><input class="input" type="datetime-local" name="at" value="${nowLocal()}"></div>
        <div class="field span2"><label>Reason / note</label><input class="input" name="note" placeholder="e.g. Re-image needed · skipped processing (manual review)" autofocus></div>
      </div>
      <div class="faint" style="font-size:12px;margin-top:10px">Tip: to log a step properly (tool, who got the data…), use the <b>✓</b> button instead.</div>`,
    foot: `<button type="button" class="btn" data-action="close-modal">Cancel</button><button type="submit" class="btn primary">Move</button>`,
    onCancel: () => render(),
    onSubmit: async (fd) => {
      const to = fd.get('to'); if (to === devStage(d)) return closeModal();
      const m = { id: uid(), stage: 'move', to, at: fd.get('at'), note: (fd.get('note') || '').trim() };
      if (!await saveDevice(c, d.id, { stage: to, milestones: [...(d.milestones || []), m], ...(to === 'released' ? { bench: false } : {}) })) return;
      closeModal();
      toast(`${devName(d)} → ${stageLabel(to)}`);
    },
  });
}

function editTaskModal(caseId, taskId, devId) {
  const c = getCase(caseId); const t = taskList(c, devId).find((x) => x.id === taskId); if (!t) return;
  openModal({
    title: 'Edit task', size: 'sm',
    body: `<div style="display:flex;flex-direction:column;gap:12px">
      <div class="field"><label>Task</label><input class="input" name="text" value="${esc(t.text)}" required autofocus></div>
      <div class="field"><label>Due date</label><input class="input" type="date" name="due" value="${esc(t.due || '')}"></div>
      <label class="row" style="gap:8px;cursor:pointer"><input type="checkbox" name="flag" ${t.flag ? 'checked' : ''} style="accent-color:var(--p-critical)"> ⚑ Flag as important</label></div>`,
    onSubmit: async (fd) => {
      if (await mutateTasks(caseId, (ts) => { const x = ts.find((y) => y.id === taskId); x.text = fd.get('text').trim() || x.text; x.due = fd.get('due') || ''; x.flag = !!fd.get('flag'); }, devId)) closeModal();
    },
  });
}

function archiveModal() {
  const c = S.current;
  const devOpen = activeDevs(c).length;
  const warn = devOpen ? [`${devOpen} device${devOpen > 1 ? 's are' : ' is'} still being worked (not returned / booked in)`] : [];
  openModal({
    title: 'Close & archive case', size: 'sm',
    body: `<div style="display:flex;flex-direction:column;gap:12px">
      <div class="muted">The case folder (record, full log, files) moves to the archive, and a printable <span class="mono">case_summary.html</span> is generated inside it. You can reopen it later.</div>
      ${warn.length ? `<div class="readonly-banner" style="margin:0">Heads up: ${warn.join(' and ')}.</div>` : ''}
      <div class="field"><label>Disposition / closing note</label><textarea class="input" name="disposition" rows="3" autofocus placeholder="e.g. Report delivered to Det. Smith 12/08; evidence returned to property"></textarea></div></div>`,
    foot: `<button type="button" class="btn" data-action="close-modal">Cancel</button><button type="submit" class="btn primary">${icon('archive')}Archive case</button>`,
    onSubmit: async (fd) => {
      const r = await api('POST', `cases/${c.id}/archive`, { disposition: fd.get('disposition') });
      closeModal();
      await refreshLists();
      S.current = null;
      toast('Case archived');
      location.hash = `#/archived/${r.id}/overview`;
    },
  });
}

// ============================================================================ 1.6: lab inventory, images & hashes, corrections
const KIND_LABEL = { software: 'Software', writeblocker: 'Write blockers', imager: 'Imagers (hardware)' };
const inv = () => S.settings.inventory || [];
const snapTool = (i) => ({ name: i.name, maker: i.maker || '', version: i.version || '', kind: i.kind });
const sameTool = (a, b) => !!a && !!b && typeof a === 'object' && a.name === b.name && (a.version || '') === (b.version || '') && (a.maker || '') === (b.maker || '');
const imgName = (im) => `Image ${im.n || '?'}`;
const sizeText = (im) => (im.size !== '' && im.size != null ? `${im.size} ${im.sizeUnit || 'GB'}` : '');
const accessText = (d) => [d.access, d.accessNote].filter(Boolean).join(' — ');
// the "how was access gained" fields matter for locked phones and encrypted media
const needsAccess = (type, lock, enc) => (isMobile(type) && /^(locked|unlocked)/i.test(lock || '')) || isEncrypted(enc);
function imgSource(im, d) {
  if (!im.source || im.source === 'device') return '';
  const p = (d.images || []).find((x) => x.id === im.source);
  return p ? `from ${imgName(p)}` : 'from an earlier image';
}
// images in chain order: each derived image right under the one it was made from
function imageChain(d) {
  const imgs = (d.images || []).slice().sort((a, b) => (a.n || 0) - (b.n || 0));
  const ids = new Set(imgs.map((x) => x.id)), out = [], seen = new Set();
  const walk = (parent, lvl) => imgs.forEach((im) => {
    const src = im.source && ids.has(im.source) ? im.source : 'device';
    if (src === parent && !seen.has(im.id)) { seen.add(im.id); out.push({ im, lvl }); walk(im.id, lvl + 1); }
  });
  walk('device', 0);
  imgs.filter((im) => !seen.has(im.id)).forEach((im) => out.push({ im, lvl: 0 }));
  return out;
}
const descendants = (d, id) => { const out = new Set([id]); let grew = true; while (grew) { grew = false; (d.images || []).forEach((x) => { if (out.has(x.source) && !out.has(x.id)) { out.add(x.id); grew = true; } }); } return out; };

// a pick list of the lab inventory; keeps whatever was recorded (even a retired or since-updated version)
function toolPicker(name, kinds, cur, none = '— Select —') {
  const items = inv().filter((i) => kinds.includes(i.kind));
  const hit = cur && items.find((i) => sameTool(snapTool(i), cur));
  let opts = `<option value="">${esc(none)}</option>`;
  if (cur && !hit) opts += `<option value="__cur" selected>${esc(toolText(cur))} (as recorded)</option>`;
  kinds.forEach((k) => {
    const g = items.filter((i) => i.kind === k && (!i.retired || (hit && hit.id === i.id)));
    if (g.length) opts += `<optgroup label="${esc(KIND_LABEL[k])}">${g.map((i) => `<option value="${i.id}" ${hit && hit.id === i.id ? 'selected' : ''}>${esc(toolText(snapTool(i)))}${i.retired ? ' (retired)' : ''}</option>`).join('')}</optgroup>`;
  });
  opts += '<option value="__other">Other — type it in…</option>';
  return `<div class="toolpick" data-tp="${name}">
    <select class="input" name="${name}__sel">${opts}</select>
    <div class="tp-other" hidden>
      <input class="input" name="${name}__name" placeholder="Name">
      <input class="input" name="${name}__version" placeholder="Version / firmware">
      <input class="input" name="${name}__maker" placeholder="Manufacturer / author">
      <label class="row faint" style="gap:6px;font-size:12px;cursor:pointer;grid-column:1/-1"><input type="checkbox" name="${name}__add" checked> Add it to my inventory</label>
    </div></div>`;
}
function readTool(fd, name, cur, kind, added) {
  const v = fd.get(name + '__sel') || '';
  if (!v) return null;
  if (v === '__cur') return cur;
  if (v === '__other') {
    const g = (k) => String(fd.get(`${name}__${k}`) || '').trim();
    const t = { name: g('name'), version: g('version'), maker: g('maker'), kind };
    if (!t.name) throw new Error('Type the name of the tool, or pick one from the list.');
    if (fd.get(name + '__add')) added.push({ id: 't' + uid(), ...t, retired: false });
    return t;
  }
  const i = inv().find((x) => x.id === v);
  return i ? snapTool(i) : null;
}
async function addToInventory(added) {
  const fresh = added.filter((a) => !inv().some((i) => sameTool(snapTool(i), a)));
  if (!fresh.length) return;
  try { S.settings = await api('PUT', 'settings', { inventory: [...inv(), ...fresh] }); } catch (e) { toast(`Saved, but couldn't add it to the inventory: ${e.message}`, true); }
}
// one or more software tools (processing / analysis)
function toolsField(tools) {
  const list = tools && tools.length ? tools : [null];
  return `<div data-toolrows>${list.map((t, i) => toolPicker('tl' + i, ['software'], t, '— Select tool —')).join('')}</div>
    <button type="button" class="btn sm ghost" data-action="tool-add" style="margin-top:6px">${icon('plus')}Another tool</button>`;
}
function readTools(fd, cur, added) {
  const out = [];
  for (let i = 0; fd.has(`tl${i}__sel`); i++) { const t = readTool(fd, 'tl' + i, (cur || [])[i], 'software', added); if (t) out.push(t); }
  return out;
}

// hashes: as many as you like, each with its algorithm (list editable in Settings)
function hashRow(h) {
  const algos = S.settings.hashAlgos || [];
  const list = !h.algo || algos.includes(h.algo) ? algos : [h.algo, ...algos];
  return `<div class="hash-row"><select class="input" name="h_algo">${h.algo ? '' : '<option value="">Unknown</option>'}${list.map((a) => `<option ${a === h.algo ? 'selected' : ''}>${esc(a)}</option>`).join('')}</select>
    <input class="input mono" name="h_value" value="${esc(h.value || '')}" placeholder="Hash value" spellcheck="false" autocomplete="off">
    <button type="button" class="btn icon ghost" data-action="hash-del" title="Remove this hash">${icon('x')}</button></div>`;
}
function hashRows(hashes) {
  const first = (S.settings.hashAlgos || [])[0] || '';
  return `<div data-hashrows>${(hashes && hashes.length ? hashes : [{ algo: first, value: '' }]).map(hashRow).join('')}</div>
    <button type="button" class="btn sm ghost" data-action="hash-add">${icon('plus')}Add another hash</button>`;
}
function readHashes(fd) {
  const algos = fd.getAll('h_algo'), vals = fd.getAll('h_value'), out = [];
  vals.forEach((raw, i) => {
    const v = String(raw || '').replace(/\s+/g, ''); if (!v) return;
    const a = algos[i] || '', len = (S.meta.hashLen || {})[a];
    if (len && !new RegExp(`^[0-9a-fA-F]{${len}}$`).test(v)) throw new Error(`That ${a} isn't right: it should be ${len} hex characters (0-9, a-f) and this one is ${v.length}. Check for a typo, or pick a different algorithm.`);
    out.push({ algo: a, value: v });
  });
  return out;
}

const blankImage = (d) => ({ id: 'i' + uid(), n: (d.images || []).reduce((m, x) => Math.max(m, x.n || 0), 0) + 1, source: 'device', method: '', format: '', tool: null,
  writeBlocker: null, hashes: [], verified: false, file: '', size: '', sizeUnit: 'GB', at: nowLocal(), note: '' });
function imageFields(d, im, withAt = true) {
  const bad = descendants(d, im.id); // an image can't be made from itself or its own copies
  const srcOpts = (d.images || []).filter((x) => !bad.has(x.id));
  return `<div class="grid2">
    <div class="field span2"><label>Made from</label><select class="input" name="source"><option value="device">The device itself</option>${srcOpts.map((x) => `<option value="${x.id}" ${im.source === x.id ? 'selected' : ''}>${esc(imgName(x))}${x.format ? ' — ' + esc(x.format) : ''}${x.tool ? ' · ' + esc(x.tool.name || x.tool) : ''}</option>`).join('')}</select></div>
    <div class="field"><label>Tool / imager</label>${toolPicker('tool', ['software', 'imager'], im.tool)}</div>
    <div class="field"><label>Write blocker</label>${toolPicker('wb', ['writeblocker'], im.writeBlocker, 'None / not applicable')}</div>
    <div class="field"><label>Method</label><input class="input" name="method" list="dl-methods" value="${esc(im.method || '')}" placeholder="Full File System, Physical…"></div>
    <div class="field"><label>Format</label><input class="input" name="format" list="dl-formats" value="${esc(im.format || '')}" placeholder="Raw / DD, E01, ZIP…"></div>
    <div class="field"><label>File name / location</label><input class="input mono" name="file" value="${esc(im.file || '')}" placeholder="26-004512_Item1.E01"></div>
    <div class="field"><label>Size</label><div class="row" style="gap:6px"><input class="input" name="size" type="number" step="any" min="0" value="${esc(im.size ?? '')}" style="flex:1;min-width:0">
      <select class="input" name="sizeUnit" style="width:78px">${['MB', 'GB', 'TB'].map((u) => `<option ${(im.sizeUnit || 'GB') === u ? 'selected' : ''}>${u}</option>`).join('')}</select></div></div>
    ${withAt ? `<div class="field span2"><label>Date &amp; time</label><input class="input" type="datetime-local" name="at" value="${esc(im.at || '')}"></div>` : ''}
    <div class="field span2"><label>Hashes</label>${hashRows(im.hashes)}</div>
    <label class="span2 row" style="gap:8px;cursor:pointer"><input type="checkbox" name="verified" ${im.verified ? 'checked' : ''} style="accent-color:var(--ok)"> <span><b>Verified</b> <span class="muted">— hashes checked against the source / acquisition</span></span></label>
    <div class="field span2"><label>Note (optional)</label><input class="input" name="imnote" value="${esc(im.note || '')}" placeholder="e.g. Base image kept on evidence NAS · working copy for AXIOM"></div>
  </div>`;
}
function readImage(fd, im, added) {
  const s = (k) => String(fd.get(k) || '').trim();
  return { ...im, source: fd.get('source') || 'device', tool: readTool(fd, 'tool', im.tool, 'software', added), writeBlocker: readTool(fd, 'wb', im.writeBlocker, 'writeblocker', added),
    method: s('method'), format: s('format'), file: s('file'), size: s('size') === '' ? '' : Number(s('size')), sizeUnit: s('sizeUnit') || 'GB',
    at: fd.has('at') ? s('at') : im.at || '', hashes: readHashes(fd), verified: !!fd.get('verified'), note: s('imnote') };
}
const imageEmpty = (im) => !im.tool && !im.method && !im.format && !im.file && im.size === '' && !im.hashes.length && !im.note;

function imageModal(caseId, devId, imgId) {
  const c = getCase(caseId), d = c && findDev(c, devId); if (!d) return;
  const ro = isArchived(c), imgs = d.images || [];
  const im = imgId ? clone(imgs.find((x) => x.id === imgId) || {}) : blankImage(d);
  if (imgId && !im.id) return;
  openModal({
    title: `${imgId ? esc(imgName(im)) : 'Add image'} — ${esc(devName(d))}`,
    body: `<fieldset class="plain" ${ro ? 'disabled' : ''}>${imageFields(d, im)}</fieldset>
      <div class="faint" style="font-size:12px;margin-top:10px">${imgId ? 'Changes are written to the case log with the old and new values.' : 'Writes one line to the case log. Add as many images as the device needs: a base image and the working copies made from it.'}</div>`,
    foot: ro ? '<button type="button" class="btn" data-action="close-modal">Close</button>'
      : `${imgId ? `<button type="button" class="btn danger ghost" data-action="image-remove" data-dev="${d.id}" data-img="${im.id}" style="margin-right:auto">${icon('trash')}Remove image</button>` : ''}
        <button type="button" class="btn" data-action="close-modal">Cancel</button><button type="submit" class="btn primary">${imgId ? 'Save image' : 'Add image'}</button>`,
    onSubmit: async (fd) => {
      if (ro) return closeModal();
      const added = [], nim = readImage(fd, im, added);
      const images = imgId ? imgs.map((x) => (x.id === nim.id ? nim : x)) : [...imgs, nim];
      if (!await saveDevice(c, d.id, { images })) return;
      await addToInventory(added);
      closeModal();
      toast(imgId ? `${imgName(nim)} updated` : `${imgName(nim)} added to ${devName(d)}`);
    },
  });
}

// correct (or remove) a history entry without moving the device anywhere
function msEditModal(caseId, devId, msId) {
  const c = getCase(caseId), d = c && findDev(c, devId); if (!d) return;
  const m = clone((d.milestones || []).find((x) => x.id === msId) || {}); if (!m.id) return;
  const curTools = m.tools && m.tools.length ? m.tools : m.tool ? [m.tool] : [];
  const linked = (d.images || []).filter((x) => (m.images || []).includes(x.id));
  const extra = {
    acquisition: `<div class="field span2"><label>Images</label><div class="muted" style="font-size:13px">${linked.length ? linked.map((x) => esc(imgName(x) + (x.format ? ' — ' + x.format : ''))).join(', ') + '. Correct them in the device\'s <b>Images &amp; hashes</b> list.' : (m.tool || m.acq || m.hash) ? esc([m.tool, m.acq, m.hash].filter(Boolean).join(' · ')) : 'None recorded.'}</div></div>`,
    processing: `<div class="field span2"><label>Processed with</label>${toolsField(curTools)}</div>`,
    analysis: `<div class="field span2"><label>Analyzed with</label>${toolsField(curTools)}</div>`,
    reporting: `<div class="field span2"><label>Provided to</label><input class="input" name="to" value="${esc(m.to || '')}"></div>`,
    return: `<div class="field span2"><label>How</label><div class="row" style="gap:16px">
        <label class="row" style="gap:6px;cursor:pointer"><input type="radio" name="method" value="returned" ${m.method !== 'booked' ? 'checked' : ''}> Returned to…</label>
        <label class="row" style="gap:6px;cursor:pointer"><input type="radio" name="method" value="booked" ${m.method === 'booked' ? 'checked' : ''}> Booked into property</label></div></div>
      <div class="field span2"><label>To whom / where</label><input class="input" name="to" value="${esc(m.to || '')}"></div>`,
    move: `<div class="field span2"><label>Moved to</label><select class="input" name="to">${S.meta.stages.concat([{ key: 'released', label: 'Released' }]).map((o) => `<option value="${o.key}" ${m.to === o.key ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></div>`,
  };
  openModal({
    title: `Correct entry — ${esc(devName(d))}`, size: 'sm',
    body: `<div class="ms-head">${icon('edit')}<div><b>${esc(msText(m, d))}</b><div class="muted" style="font-size:12px">${esc(fmtAt(m.at))}</div></div></div>
      <div class="grid2" style="margin-top:12px">${extra[m.stage] || ''}
        <div class="field span2"><label>Date &amp; time</label><input class="input" type="datetime-local" name="at" value="${esc((m.at || '').slice(0, 16))}"></div>
        <div class="field span2"><label>Note</label><input class="input" name="note" value="${esc(m.note || '')}"></div></div>
      <div class="faint" style="font-size:12px;margin-top:10px">The device stays where it is. The correction is written to the case log with the old and new values.</div>`,
    foot: `<button type="button" class="btn danger ghost" data-action="ms-remove" data-dev="${d.id}" data-ms="${m.id}" style="margin-right:auto">${icon('trash')}Remove entry</button>
      <button type="button" class="btn" data-action="close-modal">Cancel</button><button type="submit" class="btn primary">Save correction</button>`,
    onSubmit: async (fd) => {
      const added = [], nm = { ...m, at: String(fd.get('at') || ''), note: String(fd.get('note') || '').trim() };
      if (m.stage === 'processing' || m.stage === 'analysis') { nm.tools = readTools(fd, curTools, added); delete nm.tool; }
      if (fd.has('to')) nm.to = String(fd.get('to') || '').trim();
      if (fd.has('method')) nm.method = fd.get('method');
      if (!await saveDevice(c, d.id, { milestones: (d.milestones || []).map((x) => (x.id === m.id ? nm : x)) })) return;
      await addToInventory(added);
      closeModal();
      toast('Entry corrected. The change is in the case log.');
    },
  });
}

// ---------------------------------------------------------------------------- first run: whose installation is this
function setupModal() {
  const st = S.settings;
  openModal({
    title: 'Set up this installation', size: 'sm',
    body: `<div class="muted" style="margin-bottom:14px">Your name and ID are stamped on every case log entry and on the case reference printouts. You can change them any time in Settings.</div>
      <div class="grid2">
        <div class="field span2"><label>Examiner name</label><input class="input" name="examiner" value="${esc(st.examiner)}" required autofocus placeholder="Det. Jane Smith"></div>
        <div class="field"><label>ID / badge #</label><input class="input" name="examinerId" value="${esc(st.examinerId)}" placeholder="e.g. 4471"></div>
        <div class="field"><label>Unit / agency</label><input class="input" name="unit" value="${esc(st.unit)}" placeholder="Digital Forensics Unit"></div>
      </div>`,
    foot: '<button type="button" class="btn" data-action="close-modal">Later</button><button type="submit" class="btn primary">Save</button>',
    onSubmit: async (fd) => {
      const v = (k) => String(fd.get(k) || '').trim();
      S.settings = await api('PUT', 'settings', { examiner: v('examiner'), examinerId: v('examinerId'), unit: v('unit'), setupDone: true });
      closeModal();
      $('#brandSub').textContent = S.settings.unit || 'Digital Forensics';
      toast(`Set up for ${S.settings.examiner}${S.settings.examinerId ? ' (ID ' + S.settings.examinerId + ')' : ''}`);
      render();
    },
  });
}

// ---------------------------------------------------------------------------- case reference (PDF / Word)
function reportModal() {
  const c = S.current; if (!c) return;
  openModal({
    title: 'Case reference', size: 'sm',
    body: `<div class="muted" style="margin-bottom:14px">A clean, device-by-device record of this case to keep beside you while you write the report: case info, every image with its tool, write blocker and hashes, the tools used with versions, and each device's history. It's saved in the case folder and opened for you.</div>
      <label class="row" style="gap:8px;cursor:pointer;margin-bottom:8px"><input type="checkbox" name="notes" checked style="accent-color:var(--accent)"> Include my working notes</label>
      <label class="row" style="gap:8px;cursor:pointer"><input type="checkbox" name="log" checked style="accent-color:var(--accent)"> Include the case log</label>`,
    foot: `<button type="button" class="btn" data-action="close-modal">Cancel</button>
      <button type="submit" class="btn" name="fmt" value="docx">${icon('note')}Word (.docx)</button>
      <button type="submit" class="btn primary" name="fmt" value="pdf">${icon('print')}PDF</button>`,
    onSubmit: async (fd, again, submitter) => {
      const fmt = (submitter && submitter.value) || 'pdf';
      const btns = $$('#modalRoot .modal-foot button'); btns.forEach((b) => { b.disabled = true; });
      if (submitter) submitter.textContent = 'Building…';
      let r;
      try { r = await api('POST', `cases/${c.id}/report`, { format: fmt, notes: !!fd.get('notes'), log: !!fd.get('log') }); }
      catch (e) { btns.forEach((b) => { b.disabled = false; }); if (submitter) submitter.textContent = fmt === 'pdf' ? 'PDF' : 'Word (.docx)'; throw e; }
      closeModal();
      if (r.fellBack) toast(`No PDF printer was found, so the printable page was opened instead (${r.name}). Use Print → Save as PDF.`, true);
      else toast(`Saved “${r.name}” in the case folder${r.opened ? ' and opened it' : ''}`);
    },
  });
}

// ---------------------------------------------------------------------------- stats (monthly / annual stat sheets)
function statsRange(k) {
  const t = new Date(), y = t.getFullYear(), m = t.getMonth();
  const r = { month: [new Date(y, m, 1), new Date(y, m + 1, 0)], lastmonth: [new Date(y, m - 1, 1), new Date(y, m, 0)],
    year: [new Date(y, 0, 1), new Date(y, 11, 31)], lastyear: [new Date(y - 1, 0, 1), new Date(y - 1, 11, 31)] }[k];
  return r ? r.map(isoDay) : ['', ''];
}
async function loadStats() {
  if (!S.stats) { const [from, to] = statsRange('month'); S.stats = { from, to, basis: 'received', data: null }; }
  const q = S.stats;
  try { q.data = await api('GET', `stats?from=${encodeURIComponent(q.from)}&to=${encodeURIComponent(q.to)}&basis=${q.basis}`); } catch (e) { toast(e.message, true); }
}
const fmtGB = (gb) => (gb >= 1024 ? `${(gb / 1024).toFixed(2)}<small>TB</small>` : `${Math.round(gb * 10) / 10}<small>GB</small>`);
function viewStats() {
  const q = S.stats || {}, d = q.data, sm = d ? d.summary : null;
  const card = (n, l, cls = '') => `<div class="stat ${cls}"><div class="n">${n}</div><div class="l">${l}</div></div>`;
  const tbl = (title, rows, unit) => `<div class="card"><div class="card-head"><h3>${title}</h3></div>${rows.length ? `<table class="table"><tbody>${rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td style="text-align:right;width:60px"><b>${v}</b></td></tr>`).join('')}</tbody></table>` : `<div class="faint">None in this range.</div>`}${unit ? `<div class="faint" style="font-size:12px;margin-top:6px">${unit}</div>` : ''}</div>`;
  const quick = [['month', 'This month'], ['lastmonth', 'Last month'], ['year', 'This year'], ['lastyear', 'Last year']];
  return `<div class="page-head"><div><h1>Stats</h1><div class="sub">For your stat sheets. Cases are counted by the date they were ${q.basis === 'closed' ? 'closed (archived)' : 'received'}.</div></div>
    <div class="actions"><button class="btn primary" data-action="stats-export">${icon('folder')}Export spreadsheet (CSV)</button></div></div>
    <div class="card" style="margin-bottom:18px"><div class="row wrap" style="gap:12px">
      <div class="field" style="margin:0"><label>From</label><input class="input" type="date" value="${esc(q.from)}" data-stats="from"></div>
      <div class="field" style="margin:0"><label>To</label><input class="input" type="date" value="${esc(q.to)}" data-stats="to"></div>
      <div class="field" style="margin:0"><label>Count cases by</label><div class="seg"><button class="${q.basis !== 'closed' ? 'on' : ''}" data-action="stats-basis" data-val="received">Received date</button><button class="${q.basis === 'closed' ? 'on' : ''}" data-action="stats-basis" data-val="closed">Closed date</button></div></div>
      <div class="field" style="margin:0"><label>Quick pick</label><div class="seg">${quick.map(([k, l]) => `<button data-action="stats-quick" data-val="${k}" class="${statsRange(k).join() === [q.from, q.to].join() ? 'on' : ''}">${l}</button>`).join('')}</div></div>
    </div></div>
    ${!sm ? '<div class="card empty">Loading…</div>' : `
    <div class="stats" style="grid-template-columns:repeat(6,1fr)">${card(sm.cases, 'Cases')}${card(sm.examined, 'Devices examined')}${card(sm.notRequested, 'Held, not requested')}${card(sm.locked, 'Locked (examined)', sm.locked ? 'warn' : '')}${card(sm.encrypted, 'Encrypted (examined)', sm.encrypted ? 'warn' : '')}${card(fmtGB(sm.dataGB), 'Data volume examined')}</div>
    <div class="grid2" style="margin-top:18px">
      ${tbl('Devices by type', sm.byType, 'Examined devices only.')}${tbl('Cases by offense', sm.byOffense)}
      ${tbl('Cases by jurisdiction', sm.byJurisdiction)}${tbl('Access gained', sm.access, 'Locked or encrypted devices, by how they were opened.')}
    </div>
    <div class="card" style="margin-top:18px;padding:4px 6px"><table class="table"><thead><tr><th>Case</th><th>Received</th><th>Item</th><th>Device</th><th>Locked</th><th>Encrypted</th><th>Access</th><th style="text-align:right">GB</th></tr></thead><tbody>
      ${d.rows.slice(0, 400).map((r) => `<tr><td class="mono">${esc(r['Local case #'] || r['Agency case #'])}</td><td class="muted">${esc(r.Received)}</td><td>${esc(r.Item)}</td><td>${esc([r['Device type'], r['Make / model']].filter(Boolean).join(' · '))}${r.Examined === 'No' ? ' <span class="faint">(not requested)</span>' : ''}</td>
        <td>${esc(r.Locked)}</td><td>${esc(r.Encrypted)}</td><td class="muted">${esc(r['Access method'])}</td><td style="text-align:right">${esc(r['Data volume (GB)'])}</td></tr>`).join('') || '<tr><td colspan="8" class="empty">No cases in this range.</td></tr>'}
    </tbody></table></div>`}`;
}

// ---------------------------------------------------------------------------- settings: lab inventory
async function saveSettingsPatch(patch, quiet) {
  S.settings = await api('PUT', 'settings', patch);
  if (!quiet) toast('Saved');
}
function inventoryCard() {
  const tab = S.invTab || 'software';
  const items = (S.inv || []).filter((i) => i.kind === tab && (S.invRetired || !i.retired));
  const count = (k) => (S.inv || []).filter((i) => i.kind === k && !i.retired).length;
  const nRetired = (S.inv || []).filter((i) => i.kind === tab && i.retired).length;
  return `<div class="card" style="margin-bottom:18px">
    <div class="card-head"><h3>Lab inventory</h3><span class="right">
      <div class="seg">${Object.entries(KIND_LABEL).map(([k, l]) => `<button class="${tab === k ? 'on' : ''}" data-action="inv-tab" data-val="${k}">${l} <span class="faint">${count(k)}</span></button>`).join('')}</div>
      <button class="btn sm primary" data-action="inv-add">${icon('plus')}Add</button></span></div>
    <table class="table inv-table"><thead><tr><th>Name</th><th>Version / firmware</th><th>Manufacturer / author</th><th></th></tr></thead><tbody>
    ${items.map((i) => `<tr class="${i.retired ? 'retired' : ''}">
      ${['name', 'version', 'maker'].map((f) => `<td><input class="input" value="${esc(i[f])}" data-inv="${i.id}" data-invf="${f}" data-fk="inv-${i.id}-${f}" placeholder="${{ name: 'Name', version: 'e.g. 8.4.1 / FW 2.0', maker: 'e.g. Magnet Forensics' }[f]}"></td>`).join('')}
      <td style="white-space:nowrap;text-align:right"><button class="btn sm ghost" data-action="inv-retire" data-id="${i.id}">${i.retired ? 'Bring back' : 'Retire'}</button>
        <button class="btn icon ghost" data-action="inv-del" data-id="${i.id}" title="Delete">${icon('trash')}</button></td></tr>`).join('')
      || `<tr><td colspan="4" class="empty">Nothing here yet. Press <b>Add</b>.</td></tr>`}
    </tbody></table>
    <div class="row" style="margin-top:8px;gap:10px"><span class="faint" style="font-size:12px;flex:1">Each record keeps the exact name, version and maker used that day, so updating a version here never changes an old case. Retired items drop out of the pick lists but stay on the records that used them.</span>
      ${nRetired ? `<button class="btn sm ghost" data-action="inv-show-retired">${S.invRetired ? 'Hide' : 'Show'} retired (${nRetired})</button>` : ''}</div>
  </div>`;
}

// ============================================================================ events
async function handleAction(el, e) {
  const a = el.dataset.action;
  const c = S.current;
  switch (a) {
    case 'new-case': return newCaseModal();
    case 'open-case': if (e.target.closest('[data-action]') !== el) return; location.hash = `#/case/${el.dataset.id}/overview`; return;
    case 'open-archived': location.hash = `#/archived/${el.dataset.id}/overview`; return;
    case 'close-modal': if (S.modal && S.modal.onCancel) S.modal.onCancel(); return closeModal();
    case 'modal-bg': if (e.target === el) { if (S.modal && S.modal.onCancel) S.modal.onCancel(); closeModal(); } return;
    case 'open-data-folder': return api('POST', 'open-data-folder').catch((x) => toast(x.message, true));
    case 'change-data-folder': {
      if (!window.pywebview || !window.pywebview.api) return toast('Only available in the desktop app', true);
      const path = await window.pywebview.api.pick_folder();
      if (!path) return;
      if (!(await confirmModal('Move data folder?', `Use <span class="mono">${esc(path)}</span> for case data?<br><br>If that folder is empty, your current cases are <b>copied</b> there. If it already has Case Tracker data, the app switches to that data. Nothing is deleted from the old location.`, 'Use this folder'))) return;
      const r = await api('POST', 'data-folder', { path });
      S.meta.dataDir = r.dataDir;
      await refreshLists();
      toast(r.copied ? 'Data copied — now using the new folder' : 'Now using the new folder');
      return render();
    }
    case 'backup-now': {
      el.disabled = true; el.textContent = 'Backing up…';
      try {
        const r = await api('POST', 'backups');
        toast(`Backup saved and verified: ${r.files} files, ${fmtSize(r.size)}`);
      } catch (x) { toast(`Backup failed: ${x.message}`, true); }
      await loadBackups(); return render();
    }
    case 'backup-verify': {
      const r = await api('POST', 'backups/verify', { name: el.dataset.name });
      return r.ok ? toast(`✓ Backup intact: all ${r.files} files match their checksums`) : toast(`Backup damaged: ${r.error}`, true);
    }
    case 'backup-restore': {
      const e2 = (S.bk.backups || []).find((x) => x.name === el.dataset.name); if (!e2) return;
      return restoreModal({ name: e2.name }, e2);
    }
    case 'backup-restore-file': {
      if (!window.pywebview || !window.pywebview.api) return toast('Only available in the desktop app', true);
      const path = await window.pywebview.api.pick_backup(); if (!path) return;
      const r = await api('POST', 'backups/verify', { path });
      if (!r.ok) return toast(`Can't restore that file: ${r.error}`, true);
      return restoreModal({ path }, r.info);
    }
    case 'backup-folder-open': return api('POST', 'backups/open-folder').catch((x) => toast(x.message, true));
    case 'backup-folder-change': {
      if (!window.pywebview || !window.pywebview.api) return toast('Only available in the desktop app', true);
      const path = await window.pywebview.api.pick_folder(); if (!path) return;
      S.settings = await api('PUT', 'settings', { backupDir: path });
      await loadBackups(); toast('Backups will be saved there. Existing backups stay where they are.'); return render();
    }
    case 'backup-folder-default': S.settings = await api('PUT', 'settings', { backupDir: '' }); await loadBackups(); return render();
    case 'backup-auto': S.settings = await api('PUT', 'settings', { autoBackup: el.dataset.val === 'on' }); await loadBackups(); return render();
    case 'backup-keep': S.settings = await api('PUT', 'settings', { backupKeep: +el.dataset.val }); await loadBackups(); toast(`Keeping the last ${el.dataset.val} backups`); return render();
    case 'notes-to-log': {
      const ta = $('[data-field="notes"]'); if (!ta) return;
      const sel = ta.value.slice(ta.selectionStart, ta.selectionEnd).trim();
      const text = sel || ta.value.trim();
      if (!text) return toast('The notes are empty. Type something first, or write straight into the log.', true);
      if (!(await confirmModal('Add to the case log?', `<div class="muted" style="margin-bottom:8px">${sel ? 'The selected text' : 'All of the working notes'} will be added as a <b>permanent, timestamped log entry</b>. It can't be edited or deleted afterwards. The working notes stay as they are.</div>
        <div class="log-preview">${esc(text)}</div>`, 'Add to log'))) return;
      const entry = await api('POST', `cases/${c.id}/log`, { text });
      S.log.push(entry); toast('Added to the case log'); return render();
    }
    case 'radar-mode': localStorage.setItem('radarMode', el.dataset.val); return render();
    case 'lead-number': S.settings.leadNumber = el.dataset.val; S.settings = await api('PUT', 'settings', { leadNumber: el.dataset.val }); toast(el.dataset.val === 'agency' ? 'Leading with agency case #' : 'Leading with local case #'); return render();
    case 'motion': localStorage.setItem('motion', el.dataset.val); document.documentElement.classList.toggle('no-motion', el.dataset.val === 'off'); toast(el.dataset.val === 'off' ? 'Animations off' : 'Animations on'); return render();
    case 'toggle-all-tasks': S.showAllTasks = !S.showAllTasks; return render();
    case 'toggle-done': S.showDone = !S.showDone; return render();
    case 'board-prio': S.board.prio = el.dataset.val; return render();
    case 'list-prio': S.list.prio = el.dataset.val; return render();
    case 'sort': { const k = el.dataset.key; if (S.list.sort === k) S.list.dir *= -1; else { S.list.sort = k; S.list.dir = 1; } return render(); }
    case 'log-filter': S.logFilter = el.dataset.val; return render();

    // task actions (work from dashboard or case)
    case 'toggle-task': {
      const done = el.checked;
      return mutateTasks(el.dataset.case, (ts) => { const t = ts.find((x) => x.id === el.dataset.task); t.done = done; t.completedAt = done ? new Date().toISOString() : null; }, el.dataset.dev);
    }
    case 'complete-task': {
      const t = taskList(getCase(el.dataset.case), el.dataset.dev).find((x) => x.id === el.dataset.task);
      if (!await mutateTasks(el.dataset.case, (ts) => { const x = ts.find((y) => y.id === el.dataset.task); x.done = true; x.completedAt = new Date().toISOString(); }, el.dataset.dev)) return;
      return toast(`✓ ${t ? t.text : 'Task'} — done`);
    }
    case 'flag-task': return mutateTasks(el.dataset.case, (ts) => { const t = ts.find((x) => x.id === el.dataset.task); t.flag = !t.flag; }, el.dataset.dev);
    case 'edit-task': return editTaskModal(el.dataset.case, el.dataset.task, el.dataset.dev);
    case 'delete-task': {
      const t = taskList(getCase(el.dataset.case), el.dataset.dev).find((x) => x.id === el.dataset.task);
      if (await confirmModal('Delete task?', `“${esc(t.text)}” will be removed. The removal is recorded in the case log.`, 'Delete', true))
        return mutateTasks(el.dataset.case, (ts) => ts.splice(ts.findIndex((x) => x.id === el.dataset.task), 1), el.dataset.dev);
      return;
    }
    case 'open-device': {
      if (e.target.closest('[data-action]') !== el) return;
      const oc = getCase(el.dataset.id), od = oc && findDev(oc, el.dataset.dev);
      S.devOpen = el.dataset.dev; S.devFilter = od && !devActive(od) ? 'all' : 'active'; S.devQ = '';
      location.hash = `#/case/${el.dataset.id}/overview`;
      if (S.current && S.current.id === el.dataset.id) render();
      return;
    }
    case 'ms-open': return milestoneModal(el.dataset.case, el.dataset.dev);

    // dialogs: extra hash / tool rows
    case 'hash-add': {
      const host = el.parentElement.querySelector('[data-hashrows]');
      host.insertAdjacentHTML('beforeend', hashRow({ algo: (S.settings.hashAlgos || [])[0] || '', value: '' }));
      return host.lastElementChild.querySelector('input').focus();
    }
    case 'hash-del': {
      const host = el.closest('[data-hashrows]');
      if (host.children.length > 1) el.closest('.hash-row').remove(); else host.querySelector('input').value = '';
      return;
    }
    case 'tool-add': {
      const host = el.parentElement.querySelector('[data-toolrows]');
      host.insertAdjacentHTML('beforeend', toolPicker('tl' + host.children.length, ['software'], null, '— Select tool —'));
      return host.lastElementChild.querySelector('select').focus();
    }

    // settings: installation + lab inventory
    case 'setup': return setupModal();
    case 'inv-tab': S.invTab = el.dataset.val; return render();
    case 'inv-show-retired': S.invRetired = !S.invRetired; return render();
    case 'inv-add': {
      const id = 't' + uid();
      S.inv.push({ id, kind: S.invTab || 'software', name: '', maker: '', version: '', retired: false });
      render();
      const f = $(`[data-fk="inv-${id}-name"]`); if (f) f.focus();
      return;
    }
    case 'inv-retire': {
      const i = S.inv.find((x) => x.id === el.dataset.id); if (!i) return;
      i.retired = !i.retired; await saveInventory(); return toast(i.retired ? `${i.name || 'Item'} retired: it stays on the records that used it` : `${i.name || 'Item'} is back in the pick lists`);
    }
    case 'inv-del': {
      const i = S.inv.find((x) => x.id === el.dataset.id); if (!i) return;
      if (i.name && !(await confirmModal('Delete from inventory?', `<b>${esc(toolText(snapTool(i)))}</b> will be removed from your pick lists. Records that already used it keep it as written.<br><br>If it's just out of service, <b>Retire</b> it instead.`, 'Delete', true))) return;
      S.inv = S.inv.filter((x) => x.id !== i.id); await saveInventory(); return render();
    }

    // stats
    case 'stats-basis': S.stats.basis = el.dataset.val; await loadStats(); return render();
    case 'stats-quick': [S.stats.from, S.stats.to] = statsRange(el.dataset.val); await loadStats(); return render();
    case 'stats-export': {
      const q = S.stats;
      const r = await api('POST', 'stats/export', { from: q.from, to: q.to, basis: q.basis });
      return toast(`Saved “${r.name}” in the exports folder${r.opened ? ' and opened it' : ''}`);
    }

    // chips
    case 'chip-remove': {
      const key = el.dataset.key, val = el.dataset.val;
      if (el.closest('#modalRoot')) { S.modal.state[key] = S.modal.state[key].filter((v) => v !== val); return renderModalChips(key); }
      return saveCase(c.id, { [key]: (c[key] || []).filter((v) => v !== val) });
    }
  }
  if (!c) return;
  // case-level actions
  switch (a) {
    case 'set-priority': return saveCase(c.id, { priority: el.dataset.val });
    case 'toggle-pin': return saveCase(c.id, { pinned: !c.pinned });
    case 'toggle-hold': return saveCase(c.id, c.onHold ? { onHold: false } : { onHold: true });
    case 'open-folder': return api('POST', `cases/${c.id}/open-folder`).catch((x) => toast(x.message, true));
    case 'summary': return reportModal();
    case 'image-add': return imageModal(c.id, el.dataset.dev, null);
    case 'image-edit': if (e.target.closest('[data-action]') !== el) return; return imageModal(c.id, el.dataset.dev, el.dataset.img);
    case 'image-remove': {
      const d = findDev(c, el.dataset.dev), im = d && (d.images || []).find((x) => x.id === el.dataset.img); if (!im) return;
      const kids = (d.images || []).filter((x) => x.source === im.id);
      closeModal();
      if (!(await confirmModal('Remove image?', `Remove <b>${esc(imgName(im))}</b>${im.format ? ' (' + esc(im.format) + ')' : ''} from ${esc(devName(d))}? The removal, with its hashes, is recorded in the case log.${kids.length ? `<br><br>${kids.map((k) => esc(imgName(k))).join(', ')} ${kids.length > 1 ? 'were' : 'was'} made from it and will show as made from an earlier image.` : ''}`, 'Remove', true))) return;
      if (await saveDevice(c, d.id, { images: d.images.filter((x) => x.id !== im.id), milestones: (d.milestones || []).map((m) => (m.images ? { ...m, images: m.images.filter((x) => x !== im.id) } : m)) })) toast(`${imgName(im)} removed`);
      return;
    }
    case 'ms-edit': return msEditModal(c.id, el.dataset.dev, el.dataset.ms);
    case 'ms-remove': {
      const d = findDev(c, el.dataset.dev), m = d && (d.milestones || []).find((x) => x.id === el.dataset.ms); if (!m) return;
      closeModal();
      if (!(await confirmModal('Remove history entry?', `Remove “${esc(msText(m, d))}” from ${esc(devName(d))}'s history? The device stays in ${esc(devStageLabel(d))}. The removal is recorded in the case log.${(m.images || []).length ? '<br><br>Its images stay in the device\'s Images list.' : ''}`, 'Remove', true))) return;
      if (await saveDevice(c, d.id, { milestones: d.milestones.filter((x) => x.id !== m.id) })) toast('Entry removed. The removal is in the case log.');
      return;
    }
    case 'add-device': return deviceModal(null);
    case 'dev-expand': if (e.target.closest('[data-action]') !== el) return; S.devOpen = S.devOpen === el.dataset.dev ? null : el.dataset.dev; return render();
    case 'dev-filter': S.devFilter = el.dataset.val; return render();
    case 'dev-request': { const d = findDev(c, el.dataset.dev); if (!await saveDevice(c, d.id, { notRequested: !d.notRequested, ...(d.notRequested ? {} : { bench: false }) })) return; return toast(d.notRequested ? `${devName(d)} requested for exam` : `${devName(d)} marked not requested`); }
    case 'dev-bench': { const d = findDev(c, el.dataset.dev); if (!await saveDevice(c, d.id, { bench: !d.bench })) return; return toast(d.bench ? `${devName(d)} off the bench` : `⚡ ${devName(d)} is on your bench`); }
    case 'dev-prio': { const d = findDev(c, el.dataset.dev); return saveDevice(c, d.id, { priority: el.dataset.val === c.priority && !d.priority ? '' : el.dataset.val }); }
    case 'edit-device': return deviceModal(el.dataset.dev);
    case 'delete-device': {
      const d = c.devices.find((x) => x.id === el.dataset.dev);
      closeModal();
      if (await confirmModal('Remove device?', `Remove <b>${esc(d.item ? 'Item ' + d.item : d.type)}</b> ${esc(d.makeModel || '')} from this case? The removal is recorded in the log.`, 'Remove', true)) {
        if (await saveCase(c.id, { devices: c.devices.filter((x) => x.id !== d.id) })) toast('Device removed');
      }
      return;
    }
    case 'archive-case': return archiveModal();
    case 'reopen-case': {
      if (!(await confirmModal('Reopen case?', 'The case folder moves back to your active cases and becomes editable again. This is recorded in the log.', 'Reopen'))) return;
      await api('POST', `cases/${c.id}/reopen`);
      await refreshLists();
      S.current = null;
      toast('Case reopened');
      location.hash = `#/case/${c.id}/overview`;
      return;
    }
    case 'delete-case': {
      if (!(await confirmModal('Delete case?', `<b>${esc(caseText(c))}</b> will be moved to the <span class="mono">trash</span> folder inside your data folder (not permanently erased).<br><br>Finished cases should usually be <b>archived</b> instead.`, 'Move to trash', true))) return;
      await api('DELETE', `cases/${c.id}`);
      await refreshLists();
      S.current = null;
      toast('Case moved to trash');
      location.hash = '#/dashboard';
    }
  }
}

document.addEventListener('mouseover', (e) => {
  if (!Sphere.raf && !Sphere.ctx) return;
  if (e.target.closest('#radar')) return;
  const el = e.target.closest('.dash-col [data-id], .dash-col [data-case], .dash-col [data-case-id], .runway [data-id]');
  Sphere.focus(el ? (el.dataset.id || el.dataset.case || el.dataset.caseId) : null);
});
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  if (el.tagName === 'INPUT' && el.type === 'checkbox') { handleAction(el, e); return; }
  if (el.tagName === 'A') return;
  handleAction(el, e).catch?.((x) => toast(x.message, true));
});

// field edits (save on change = blur/enter, so the log gets one entry per real edit)
function commitField(el) {
  if (!el.dataset.field || !S.current || isArchived(S.current)) return;
  const v = el.value;
  if (el.type === 'date' && v && (Number(v.slice(0, 4)) < 1990 || Number(v.slice(0, 4)) > 2100)) return; // half-typed year
  if ((S.current[el.dataset.field] || '') !== v) saveCase(S.current.id, { [el.dataset.field]: v });
}
function commitDevField(el) {
  const c = S.current; if (!c || isArchived(c)) return;
  const d = findDev(c, el.dataset.dev); if (!d) return;
  const v = el.value;
  if (el.type === 'date' && v && (Number(v.slice(0, 4)) < 1990 || Number(v.slice(0, 4)) > 2100)) return;
  if ((d[el.dataset.devfield] || '') !== v) saveDevice(c, d.id, { [el.dataset.devfield]: v });
}
// device dialog: lock state only for phones/tablets; encryption type only when encrypted
// device dialog: "how was access gained" only for locked phones / encrypted media
function syncAccessFields() {
  const g = (n) => { const x = $(`#modalRoot [name="${n}"]`); return x ? x.value : ''; };
  const show = needsAccess(g('type'), $('#modalRoot [data-lockfield]')?.hidden ? '' : g('lockState'), g('encryption'));
  $$('#modalRoot [data-accfield]').forEach((f) => { f.hidden = !show; });
}
document.addEventListener('input', (e) => {
  const el = e.target; if (!el.closest || !el.closest('#modalRoot')) return;
  if (el.name === 'type') { const f = $('#modalRoot [data-lockfield]'); if (f) f.hidden = !isMobile(el.value); syncAccessFields(); }
});
document.addEventListener('change', (e) => {
  const el = e.target; if (!el.closest || !el.closest('#modalRoot')) return;
  if (el.name === 'encryption') { const f = $('#modalRoot [data-encfield]'); if (f) { f.hidden = !isEncrypted(el.value); if (!f.hidden) f.querySelector('input').focus(); } }
  if (el.name === 'type') { const f = $('#modalRoot [data-lockfield]'); if (f) f.hidden = !isMobile(el.value); }
  if (['type', 'lockState', 'encryption'].includes(el.name)) syncAccessFields();
  // tool pickers: "Other — type it in…" opens the name / version / maker boxes
  const tp = el.closest('[data-tp]');
  if (tp && el.tagName === 'SELECT') { const o = tp.querySelector('.tp-other'); o.hidden = el.value !== '__other'; if (!o.hidden) o.querySelector('input').focus(); }
});
document.addEventListener('focusout', (e) => { if (e.target.type === 'date') { if (e.target.dataset.devfield) commitDevField(e.target); else commitField(e.target); } });
document.addEventListener('input', (e) => { if (e.target.dataset && e.target.dataset.devq !== undefined) { S.devQ = e.target.value; render(); } });
document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset.field && !(el.type === 'date' && document.activeElement === el)) commitField(el);
  if (el.dataset.devfield && !(el.type === 'date' && document.activeElement === el)) commitDevField(el);
  if (el.dataset.devstage !== undefined && S.current) { const d = findDev(S.current, el.dataset.dev); if (d) moveDevice(S.current, d, el.value); }
  if (el.dataset.change === 'list-stage') { S.list.stage = el.value; render(); }
  if (el.dataset.setting) {
    const key = el.dataset.setting, vals = [...new Set(el.value.split('\n').map((x) => x.trim()).filter(Boolean))];
    if (vals.join('\n') !== (S.settings[key] || []).join('\n')) saveSettingsPatch({ [key]: vals }).catch((x) => toast(`Not saved — ${x.message}`, true));
  }
  if (el.dataset.settingS) {
    const key = el.dataset.settingS, v = el.value.trim();
    if (v !== (S.settings[key] || '')) saveSettingsPatch({ [key]: v }).then(() => { $('#brandSub').textContent = S.settings.unit || 'Digital Forensics'; }).catch((x) => toast(`Not saved — ${x.message}`, true));
  }
  if (el.dataset.inv) {
    const i = (S.inv || []).find((x) => x.id === el.dataset.inv);
    if (i) { i[el.dataset.invf] = el.value; if ((i.name || '').trim()) saveInventory().then((ok) => ok && toast('Inventory saved')); }
  }
  if (el.dataset.stats && S.stats) { S.stats[el.dataset.stats] = el.value; loadStats().then(render); }
});
document.addEventListener('keydown', (e) => {
  const el = e.target;
  if (el.dataset && el.dataset.field && el.tagName === 'INPUT' && e.key === 'Enter') { el.blur(); return; }
  // chips: Enter or comma adds
  const chips = el.closest && el.closest('[data-chips]');
  if (chips && el.tagName === 'INPUT' && (e.key === 'Enter' || (e.key === ',' && chips.dataset.chips !== 'suspects'))) {
    e.preventDefault();
    addChip(chips.dataset.chips, el.value, !!el.closest('#modalRoot'));
    el.value = '';
    return;
  }
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && el.tagName === 'TEXTAREA' && el.closest('[data-form="add-note"]')) {
    e.preventDefault(); el.closest('form').requestSubmit(); return;
  }
  if (e.key === 'Escape') {
    if (S.modal) { if (S.modal.onCancel) S.modal.onCancel(); closeModal(); return; }
    $('#searchResults').hidden = true;
    if (el.blur) el.blur();
    return;
  }
  const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
  if (!typing && !S.modal && !e.ctrlKey && !e.metaKey && !e.altKey) {
    if (e.key === 'n' || e.key === 'N') { e.preventDefault(); newCaseModal(); }
    if (e.key === '/') { e.preventDefault(); $('#globalSearch').focus(); }
  }
});
document.addEventListener('input', (e) => {
  const el = e.target;
  // datalist pick in a chips input
  const chips = el.closest && el.closest('[data-chips]');
  if (chips && (!e.inputType || e.inputType === 'insertReplacementText') && el.value) {
    addChip(chips.dataset.chips, el.value, !!el.closest('#modalRoot'));
    el.value = '';
    return;
  }
  if (el.dataset.input === 'list-q') { S.list.q = el.value; render(); }
  if (el.dataset.input === 'archive-q') { S.archiveQ = el.value; render(); }
});
function addChip(key, raw, inModal) {
  const val = (key === 'suspects' ? raw : raw.replace(/,$/, '')).trim(); if (!val) return;
  if (inModal) {
    const arr = S.modal.state[key] || (S.modal.state[key] = []);
    if (!arr.includes(val)) arr.push(val);
    return renderModalChips(key);
  }
  const c = S.current; if (!c || isArchived(c)) return;
  if ((c[key] || []).includes(val)) return;
  saveCase(c.id, { [key]: [...(c[key] || []), val] });
}

document.addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const kind = form.dataset.form;
  try {
    if (kind === 'modal' && S.modal && S.modal.onSubmit) return await S.modal.onSubmit(new FormData(form), e.submitter && e.submitter.name === 'again', e.submitter);
    if (kind === 'add-task' && S.current) {
      const fd = new FormData(form);
      const text = (fd.get('text') || '').trim(); if (!text) return;
      const t = { id: uid(), text, done: false, due: fd.get('due') || '', flag: !!fd.get('flag'), created: new Date().toISOString() };
      if (!await mutateTasks(S.current.id, (ts) => ts.push(t), form.dataset.dev)) return; // failed: leave the typed text in the box
      form.reset();
      const inp = $(`[data-fk="${form.querySelector('[name=text]').dataset.fk}"]`); if (inp) inp.focus();
    }
    if (kind === 'add-note' && S.current) {
      const text = (new FormData(form).get('text') || '').trim(); if (!text) return;
      form.reset();
      let entry;
      try { entry = await api('POST', `cases/${S.current.id}/log`, { text }); }
      catch (x) { form.querySelector('[name=text]').value = text; throw x; } // don't lose what was typed
      S.log.push(entry);
      toast('Log entry added');
      render();
    }
  } catch (x) { toast(x.message, true); }
});

// ---------------------------------------------------------------------------- global search
let searchSel = 0;
function runSearch() {
  const q = $('#globalSearch').value.trim();
  const box = $('#searchResults');
  if (!q) { box.hidden = true; return; }
  const res = [...S.cases.map((c) => ({ c, arch: false })), ...S.archive.map((c) => ({ c, arch: true }))].filter(({ c }) => caseMatches(c, q)).slice(0, 12);
  searchSel = Math.min(searchSel, Math.max(0, res.length - 1));
  box.innerHTML = res.map(({ c, arch }, i) => `<div class="sr ${i === searchSel ? 'sel' : ''}" data-go="${arch ? 'archived' : 'case'}/${c.id}">
    ${sigil(c, 30)}
    <div style="min-width:0;flex:1"><div style="font-weight:600">${caseLabel(c)}</div><div class="muted" style="font-size:12px">${caseSub(c)}</div></div>${arch ? '<span class="pill">Archived</span>' : prioPill(c.priority)}</div>`).join('')
    || '<div class="sr muted">No matches</div>';
  box.hidden = false;
}
$('#globalSearch').addEventListener('input', () => { searchSel = 0; runSearch(); });
$('#globalSearch').addEventListener('focus', runSearch);
$('#globalSearch').addEventListener('keydown', (e) => {
  const items = $$('#searchResults .sr[data-go]');
  if (e.key === 'ArrowDown') { e.preventDefault(); searchSel = Math.min(searchSel + 1, items.length - 1); runSearch(); }
  if (e.key === 'ArrowUp') { e.preventDefault(); searchSel = Math.max(searchSel - 1, 0); runSearch(); }
  if (e.key === 'Enter' && items[searchSel]) { location.hash = '#/' + items[searchSel].dataset.go + '/overview'; e.target.value = ''; e.target.blur(); $('#searchResults').hidden = true; }
});
$('#searchResults').addEventListener('mousedown', (e) => {
  const sr = e.target.closest('[data-go]'); if (!sr) return;
  e.preventDefault();
  location.hash = '#/' + sr.dataset.go + '/overview';
  $('#globalSearch').value = ''; $('#globalSearch').blur(); $('#searchResults').hidden = true;
});
$('#globalSearch').addEventListener('blur', () => setTimeout(() => { $('#searchResults').hidden = true; }, 150));

// ============================================================================ boot
(async function boot() {
  try {
    [S.meta, S.settings] = await Promise.all([api('GET', 'meta'), api('GET', 'settings')]);
    await refreshLists();
  } catch (e) {
    $('#page').innerHTML = `<div class="card empty"><div class="big">⚠️</div>Can't reach the Case Tracker server. If you started it from a script, make sure that window is still open.<br><span class="mono">${esc(e.message)}</span></div>`;
    return;
  }
  $('#versionLabel').textContent = `v${S.meta.version} · local only`;
  $('#brandSub').textContent = S.settings.unit || 'Digital Forensics';
  $('#todayLabel').textContent = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  localStorage.removeItem('theme'); // dark only
  Plexus.start();
  window.addEventListener('hashchange', onRoute);
  if (S.meta.settingsWarning) toast(S.meta.settingsWarning, true);
  // refresh when returning to the tab (e.g. after editing files elsewhere) and at midnight-ish for countdowns
  window.addEventListener('focus', async () => { if (!S.modal && !['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) { await refreshLists(); if (S.route.name !== 'case' && S.route.name !== 'archived') render(); } });
  await onRoute();
  if (!S.settings.setupDone) setupModal(); // first run: whose installation is this
})();
