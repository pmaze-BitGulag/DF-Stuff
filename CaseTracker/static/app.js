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
const stageLabel = (k) => (S.meta.stages.find((s) => s.key === k) || {}).label || k;
const stageIdx = (k) => S.meta.stages.findIndex((s) => s.key === k);
const prioLabel = (k) => (S.meta.priorities.find((p) => p.key === k) || {}).label || k;
const devStatusLabel = (k) => (S.meta.deviceStatuses.find((p) => p.key === k) || {}).label || k || 'Received';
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
  const lead = leadNo(c), bits = [];
  if (c.agency || (c.agencyCaseNo && c.agencyCaseNo !== lead)) bits.push(`${esc(c.agency || 'Agency')}${c.agencyCaseNo && c.agencyCaseNo !== lead ? ` <span class="mono">${esc(c.agencyCaseNo)}</span>` : ''}`);
  if (c.localCaseNo && c.localCaseNo !== lead) bits.push(`Local <span class="mono">${esc(c.localCaseNo)}</span>`);
  if (c.caseAgent) bits.push(esc(c.caseAgent));
  return bits.join('<span class="faint"> · </span>');
}
// Work lives in two places: case-level tasks (legal, report, delivery) and each device's own task list.
// openTasks() returns both; device tasks come back as copies tagged with _dev (the device id).
const caseOpenTasks = (c) => (c.tasks || []).filter((t) => !t.done);
const devName = (d) => (d.item ? 'Item ' + d.item : d.type || 'Device');
const devDesc = (d) => [d.item ? d.type : '', d.makeModel].filter(Boolean).join(' · ');
const devPrio = (c, d) => d.priority || c.priority;
const devTasks = (d) => d.tasks || [];
const devOpenTasks = (d) => devTasks(d).filter((t) => !t.done).map((t) => ({ ...t, _dev: d.id }));
const openTasks = (c) => [...caseOpenTasks(c), ...(c.devices || []).flatMap(devOpenTasks)];
const allTasksCount = (c) => (c.tasks || []).length + (c.devices || []).reduce((n, d) => n + devTasks(d).length, 0);
const findDev = (c, id) => (c.devices || []).find((d) => d.id === id);
// little "Item 7 · SanDisk" chip shown next to device tasks
function devChip(c, devId, cls = '') {
  const d = findDev(c, devId); if (!d) return '';
  return `<span class="dev-chip ${cls} ${d.bench ? 'bench' : ''}" style="--pc:var(--p-${devPrio(c, d)})">${d.bench ? '<b>⚡</b>' : ''}${esc(devName(d))}${devDesc(d) ? `<span>${esc(devDesc(d))}</span>` : ''}</span>`;
}
const allTools = (c) => [...new Set([...(c.tools || []), ...(c.devices || []).flatMap((d) => d.tools || [])])].sort();
const isArchived = (c) => c && c._where === 'archive';
const DONE_DEV = ['analyzed', 'returned', 'unable'];

function sortTasks(tasks) {
  return [...tasks].sort((a, b) => {
    if (!!a.flag !== !!b.flag) return a.flag ? -1 : 1;
    const da = a.due || '9999', db = b.due || '9999';
    if (da !== db) return da < db ? -1 : 1;
    return 0;
  });
}
function nextTask(c) { return sortTasks(openTasks(c))[0]; }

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
  const ad = daysUntil(c.authorityExpires);
  if (ad !== null) {
    if (ad < 0) { s += 30; why.push(['bad', 'Legal deadline passed']); }
    else if (ad <= 2) { s += 70; why.push(['bad', `Legal deadline ${rel(ad)}`]); }
    else if (ad <= 7) { s += 40; why.push(['warn', `Legal deadline ${rel(ad)}`]); }
  }
  const cd = daysUntil(c.courtDate);
  if (cd !== null && cd >= 0 && cd <= 21) { s += cd <= 7 ? 45 : 25; why.push([cd <= 7 ? 'bad' : 'warn', `Court ${rel(cd)}`]); }
  const od = openTasks(c).filter((t) => t.due && daysUntil(t.due) < 0).length;
  if (od) { s += 15 * od; why.push(['bad', `${od} overdue task${od > 1 ? 's' : ''}`]); }
  const bench = (c.devices || []).filter((d) => d.bench).length;
  if (bench) { s += 25; why.push(['accent', `⚡ ${bench} device${bench > 1 ? 's' : ''} on bench`]); }
  const devDue = (c.devices || []).filter((d) => !DONE_DEV.includes(d.status)).map((d) => daysUntil(d.due)).filter((x) => x !== null);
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
  alert: '<path d="M12 3 2 20h20zM12 10v4M12 17h.01"/>',
};
const icon = (n, cls = '') => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[n] || ''}</svg>`;
function deviceIcon(type) {
  const t = (type || '').toLowerCase();
  if (/phone|mobile|cell/.test(t)) return 'phone';
  if (/tablet|ipad/.test(t)) return 'tablet';
  if (/laptop|macbook|notebook/.test(t)) return 'laptop';
  if (/desktop|tower|computer|server/.test(t)) return 'desktop';
  if (/usb|flash|thumb|sd|memory card/.test(t)) return 'usb';
  if (/hdd|ssd|drive|disk/.test(t)) return 'drive';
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
  const i = stageIdx(c.stage);
  return `<div class="stage-mini">${S.meta.stages.map((_, k) => `<i class="${k <= i ? (c.onHold ? 'on hold' : 'on') : ''}"></i>`).join('')}</div>
    <div class="stage-label">${c.onHold ? '⏸ ' : ''}${esc(stageLabel(c.stage))}</div>`;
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
  return dl('dl-tools', st.tools) + dl('dl-devtypes', st.deviceTypes) + dl('dl-agencies', allAgencies) + dl('dl-tags', allTags);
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
  render();
  $('#main').scrollTop = 0;
}
async function refreshLists() {
  [S.cases, S.archive] = await Promise.all([api('GET', 'cases'), api('GET', 'archive')]);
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
  const views = { dashboard: viewDashboard, board: viewBoard, cases: viewCases, archive: viewArchive, settings: viewSettings, case: viewCase, archived: viewCase };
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
    ['settings', 'settings', 'Settings'],
  ];
  $('#nav').innerHTML = items.map(([k, ic, label, n]) =>
    `<a class="nav-item ${act === k ? 'active' : ''}" href="#/${k}">${icon(ic)}${label}${n !== undefined ? `<span class="count">${n}</span>` : ''}</a>`).join('');
}

// ---------------------------------------------------------------------------- dashboard
function allOpenTasksOrdered() {
  return S.cases.filter((c) => !c.onHold).flatMap((c) => { const u = urgency(c).score; return openTasks(c).map((t) => {
    const dv = t._dev ? findDev(c, t._dev) : null;
    const dd = dv && dv.due ? daysUntil(dv.due) : null;
    const d = t.due ? daysUntil(t.due) : dd;                  // a device's due date counts for its tasks
    return { t, c, dv, d, bench: !!(dv && dv.bench), p: PRIO_W[dv ? devPrio(c, dv) : c.priority] ?? 30, u };
  }); })
    .sort((a, b) => {
      const oa = a.d !== null && a.d < 0, ob = b.d !== null && b.d < 0;
      if (oa !== ob) return oa ? -1 : 1;                       // overdue first
      if (a.bench !== b.bench) return a.bench ? -1 : 1;        // then what's on my bench
      if (!!a.t.flag !== !!b.t.flag) return a.t.flag ? -1 : 1; // then flagged
      const da = a.d ?? 9999, db = b.d ?? 9999;
      if (da !== db) return da - db;                           // then soonest due
      if (a.p !== b.p) return b.p - a.p;                       // then device / case priority
      return b.u - a.u;                                        // then most urgent case
    });
}
function heat(d) {
  if (d === null) return 'var(--faint)';
  if (d < 0) return 'var(--bad)';
  if (d === 0) return 'var(--p-critical)';
  if (d <= 3) return 'var(--p-high)';
  if (d <= 7) return 'var(--p-medium)';
  return 'var(--accent)';
}
const dueText = (d) => d === null ? 'no date' : d < 0 ? `${-d}d overdue` : d === 0 ? 'due today' : d === 1 ? 'tomorrow' : `in ${d}d`;

function viewDashboard() {
  const cases = S.cases.map((c) => ({ c, u: urgency(c) })).sort((a, b) => b.u.score - a.u.score);
  const tasks = allOpenTasksOrdered();
  const overdueTasks = tasks.filter((x) => x.d !== null && x.d < 0).length;
  const overdueCases = S.cases.filter((c) => daysUntil(c.dueDate) !== null && daysUntil(c.dueDate) < 0).length;
  const due7 = S.cases.filter((c) => { const d = daysUntil(c.dueDate); return d !== null && d >= 0 && d <= 7; }).length;
  const hot = S.cases.filter((c) => c.priority === 'critical' || c.priority === 'high').length;
  const devPending = S.cases.flatMap((c) => c.devices || []).filter((d) => !DONE_DEV.includes(d.status)).length;
  const hr = new Date().getHours();
  const greet = hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening';
  const name = S.settings.examiner ? ', ' + esc(S.settings.examiner.split(' ')[0]) : '';

  if (!S.cases.length) {
    return `<div class="page-head"><div><div class="hud-label">Situation report</div><h1>${greet}${name}</h1><div class="sub">No active cases yet.</div></div></div>
      <div class="card hud empty" style="padding:70px 20px"><div class="big">🛰️</div>
      <div style="font-size:17px;font-weight:600;color:var(--text);margin-bottom:6px">Your radar is clear</div>
      <div style="margin-bottom:18px">Add a case and it appears on the radar, the runway and your mission queue.</div>
      <button class="btn primary" data-action="new-case">${icon('plus')}New Case</button></div>`;
  }
  const stat = (n, label, cls, ic) => `<div class="stat ${cls}"><div class="stat-ic">${icon(ic)}</div><div class="n" data-count="${n}">${n}</div><div class="l">${label}</div></div>`;
  return `
  <div class="page-head">
    <div><div class="hud-label">Situation report · ${new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}</div>
      <h1>${greet}${name}</h1><div class="sub">${overdueCases + overdueTasks ? `<span style="color:var(--bad)">${overdueCases + overdueTasks} thing${overdueCases + overdueTasks > 1 ? 's' : ''} overdue.</span> ` : 'Nothing overdue. '}${radarMode() === 'sphere' ? 'Highest on the globe = do it first.' : 'Closest to the centre of the radar = do it first.'}</div></div>
    <div class="actions"><a class="btn" href="#/board">${icon('board')}Board</a><button class="btn primary" data-action="new-case">${icon('plus')}New Case</button></div>
  </div>
  <div class="stats">
    ${stat(S.cases.length, 'Active cases', '', 'folder')}
    ${stat(hot, 'Critical / high', hot ? 'warn' : '', 'flag')}
    ${stat(due7, 'Due in 7 days', due7 ? 'warn' : '', 'clock')}
    ${stat(overdueCases + overdueTasks, `Overdue · ${overdueCases} case${overdueCases === 1 ? '' : 's'} · ${overdueTasks} task${overdueTasks === 1 ? '' : 's'}`, overdueCases + overdueTasks ? 'bad' : 'ok', 'alert')}
    ${stat(devPending, 'Devices in progress', '', 'phone')}
  </div>
  <div class="dash2">
    <div class="card hud radar-card ${radarMode() === 'sphere' ? 'space' : ''}">
      <div class="card-head"><h3>Case ${radarMode() === 'sphere' ? 'Galaxy' : 'Radar'}</h3><span class="hint">${radarMode() === 'sphere' ? 'higher = due sooner · red cap = overdue · wedge = stage · drag to orbit · scroll to fly · click a star' : 'centre = most urgent · slice = stage · colour = priority · size = devices'}</span>
        <div class="seg sm" style="margin-left:auto"><button class="${radarMode() === 'sphere' ? 'on' : ''}" data-action="radar-mode" data-val="sphere">3D</button><button class="${radarMode() === 'flat' ? 'on' : ''}" data-action="radar-mode" data-val="flat">Flat</button></div></div>
      <div class="radar-wrap" id="radar"><canvas></canvas><div class="radar-tip"></div>
        ${radarMode() === 'sphere' ? `<div class="sph-ctl"><button data-sph="full" title="Full screen (Esc to exit)">⛶</button><button data-sph="spin" title="Auto-rotate">⟳</button><button data-sph="in" title="Fly in">+</button><button data-sph="out" title="Fly out">−</button><button data-sph="reset" title="Reset view">⌂</button></div><div class="sph-detail"></div>` : ''}</div>
      <div class="radar-legend">${S.meta.priorities.map((p) => `<span><i style="background:var(--p-${p.key});box-shadow:0 0 8px var(--p-${p.key})"></i>${esc(p.label)}</span>`).join('')}
        <span><i class="pulse-dot"></i>Overdue</span><span><i class="link-dot"></i>Same agency / agent</span></div>
    </div>
    <div class="dash-col">
      ${nextActionCard(tasks[0])}
      ${benchCard()}
      <div class="card">${missionQueue(tasks.slice(1))}</div>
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

function nextActionCard(x) {
  if (!x) return `<div class="card hud next-card"><div class="hud-label">Next action</div><div class="na-text">All tasks complete ✨</div><div class="muted">Add tasks to a case and the most urgent one appears here.</div></div>`;
  const { t, c, d } = x;
  return `<div class="card hud next-card" data-case-id="${c.id}" style="--hc:${heat(d)}">
    <div class="row"><div class="hud-label">Next action</div><span class="grow"></span><span class="na-due" style="color:${heat(d)}">${t.flag ? '⚑ ' : ''}${dueText(d)}</span></div>
    <div class="na-text">${esc(t.text)}</div>
    ${t._dev ? `<div style="margin:-4px 0 10px">${devChip(c, t._dev, 'lg')}</div>` : ''}
    <div class="na-case" data-action="open-case" data-id="${c.id}">${sigil(c, 30)}<div><b>${caseLabel(c)}</b><div class="muted" style="font-size:12px">${caseSub(c)}</div></div>${prioPill(c.priority)}</div>
    <div class="row" style="margin-top:14px;gap:8px">
      <button class="btn primary" data-action="complete-task" data-case="${c.id}" data-dev="${t._dev || ''}" data-task="${t.id}">${icon('check')}Done</button>
      <button class="btn" data-action="open-case" data-id="${c.id}">Open case</button>
      <span class="grow"></span>
      <button class="btn icon ghost" title="Edit / reschedule" data-action="edit-task" data-case="${c.id}" data-dev="${t._dev || ''}" data-task="${t.id}">${icon('edit')}</button>
    </div>
  </div>`;
}

// what's physically on my bench right now, across every case
function benchCard() {
  const items = S.cases.flatMap((c) => (c.devices || []).filter((d) => d.bench).map((d) => ({ c, d })))
    .sort((a, b) => (PRIO_W[devPrio(b.c, b.d)] ?? 30) - (PRIO_W[devPrio(a.c, a.d)] ?? 30));
  return `<div class="card bench-card"><div class="card-head"><h3>⚡ On My Bench</h3><span class="hint">${items.length ? `${items.length} device${items.length > 1 ? 's' : ''} in hand` : 'devices you are working now'}</span></div>
    ${items.length ? items.map(({ c, d }) => {
      const all = devTasks(d), ot = sortTasks(devOpenTasks(d)), done = all.length - ot.length, pr = devPrio(c, d);
      return `<div class="bn-row" data-action="open-device" data-id="${c.id}" data-dev="${d.id}" data-case-id="${c.id}" style="--pc:var(--p-${pr})">
        <span class="bn-ico">${icon(deviceIcon(d.type))}</span>
        <div class="bn-txt"><div><b>${esc(devName(d))}</b> <span class="muted">${esc(d.makeModel || d.type || '')}</span></div>
          <div class="bn-case">${caseLabel(c, 'sm')}</div>
          ${ot[0] ? `<div class="bn-next">→ ${esc(ot[0].text)}</div>` : '<div class="bn-next faint">No open tasks — add the next step</div>'}</div>
        <div class="bn-prog"><svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="15" fill="none" stroke="var(--ring-track)" stroke-width="3.5"/><circle cx="18" cy="18" r="15" fill="none" stroke="var(--pc)" stroke-width="3.5" stroke-linecap="round" stroke-dasharray="${(all.length ? done / all.length : 0) * 94.2} 94.2" transform="rotate(-90 18 18)"/></svg><span>${done}/${all.length}</span></div>
      </div>`;
    }).join('') : `<div class="faint" style="font-size:12.5px;padding:4px 2px 2px">Open a case's <b>Devices</b> tab and tap <b>⚡</b> on the devices you're working. They'll show here and jump to the top of your queue.</div>`}
  </div>`;
}

function missionQueue(list) {
  const lim = S.showAllTasks ? list.length : 9;
  return `<div class="card-head"><h3>Mission Queue</h3><span class="hint">overdue → ⚡ bench → flagged → soonest</span></div>
    ${list.length ? list.slice(0, lim).map(({ t, c, d }, i) => `<div class="mq-row" data-case-id="${c.id}" style="--hc:${heat(d)}">
      <span class="mq-n">${i + 2}</span>
      <input type="checkbox" class="check" data-action="toggle-task" data-case="${c.id}" data-dev="${t._dev || ''}" data-task="${t.id}" title="Mark done">
      <div class="mq-txt"><div>${t.flag ? '<span class="flag">⚑</span> ' : ''}${esc(t.text)}</div>
        <div class="mq-case" ${t._dev ? `data-action="open-device" data-id="${c.id}" data-dev="${t._dev}"` : `data-action="open-case" data-id="${c.id}"`}>${sigil(c, 14)}${caseLabel(c, 'sm')}${t._dev ? devChip(c, t._dev) : ''}</div></div>
      <span class="mq-due">${dueText(d)}</span>
    </div>`).join('') : '<div class="empty" style="padding:16px">Nothing else queued.</div>'}
    ${list.length > 9 ? `<div style="text-align:center;margin-top:8px"><button class="btn sm ghost" data-action="toggle-all-tasks">${S.showAllTasks ? 'Show fewer' : `Show all ${list.length}`}</button></div>` : ''}`;
}

function pipeline() {
  const st = S.meta.stages;
  const counts = st.map((s) => S.cases.filter((c) => c.stage === s.key));
  const max = Math.max(1, ...counts.map((x) => x.length));
  return `<div class="card-head"><h3>Exam Pipeline</h3><span class="right"><a class="btn sm ghost" href="#/board">Board →</a></span></div>
    <div class="pipe">${st.map((s, i) => {
      const n = counts[i].length;
      return `<a class="pipe-node ${n ? 'has' : ''}" href="#/board" style="--k:${n / max}">
        <div class="pipe-orb"><span>${n}</span></div><div class="pipe-l">${esc(s.label)}</div>
        <div class="pipe-sig">${counts[i].slice(0, 4).map((c) => sigil(c, 16)).join('')}${n > 4 ? `<span class="faint">+${n - 4}</span>` : ''}</div></a>`;
    }).join('<div class="pipe-link"><i></i></div>')}</div>
    ${S.cases.some((c) => c.onHold) ? `<div class="muted" style="font-size:12.5px;margin-top:10px">⏸ ${S.cases.filter((c) => c.onHold).length} on hold</div>` : ''}`;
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
      ${nt ? `<div class="next"><b>Next:</b> ${nt.flag ? '<span class="flag">⚑</span> ' : ''}${esc(nt.text)}${nt._dev ? ' ' + devChip(c, nt._dev) : ''}${nt.due ? ` <span class="muted">· ${rel(daysUntil(nt.due))}</span>` : ''}</div>` : ''}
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
function viewBoard() {
  const f = S.board.prio;
  const cases = S.cases.filter((c) => !f || c.priority === f).map((c) => ({ c, u: urgency(c) }));
  return `<div class="page-head"><div><h1>Board</h1><div class="sub">Drag cards between columns as exams progress.</div></div>
    <div class="actions">${prioSeg('board-prio', f)}<button class="btn primary" data-action="new-case">${icon('plus')}New Case</button></div></div>
    <div class="board">${S.meta.stages.map((s) => {
      const col = cases.filter(({ c }) => c.stage === s.key).sort((a, b) => b.u.score - a.u.score);
      return `<div class="col" data-stage="${s.key}"><div class="col-head">${esc(s.label)} <span class="n">${col.length}</span></div>
        ${col.map(({ c, u }) => boardCard(c, u)).join('') || '<div class="faint" style="text-align:center;padding:20px 0;font-size:12.5px">Drop cases here</div>'}</div>`;
    }).join('')}</div>`;
}
function boardCard(c, u) {
  const tt = (c.tasks || []).length, td = (c.tasks || []).filter((t) => t.done).length;
  const dd = daysUntil(c.dueDate);
  const nd = nearestDeadline(c);
  const win = Math.max(1, (dd ?? (nd ? nd.d : 0)) - (daysUntil(c.receivedDate) ?? -14));
  return `<div class="bcard" draggable="true" data-id="${c.id}" data-action="open-case" style="--h:${caseHue(c)}">
    <span class="bar" style="background:var(--p-${c.priority});box-shadow:0 0 10px var(--p-${c.priority})"></span>
    <div class="bc-top">${sigil(c, 34)}<div style="min-width:0;flex:1">
      <div class="t bc-no">${c.pinned ? '📌 ' : ''}${esc(leadNo(c) || caseName(c))}</div>
      <div class="bc-name">${leadNo(c) ? esc(caseName(c)) : ''}</div>
      <div class="nums">${caseSub(c)}</div></div>
      ${nd ? `<div class="bc-ring" title="${esc(nd.kind)} ${dueText(nd.d)}">${ringGauge(nd.d, win, heat(nd.d), 40)}<small class="${nd.d <= 0 ? 'bad' : ''}">${nd.d < 0 ? 'over' : nd.d === 0 ? 'today' : nd.d === 1 ? 'day' : 'days'}</small></div>` : ''}</div>
    <div class="foot">${prioPill(c.priority)}
      ${c.onHold ? '<span class="pill warn">⏸ Hold</span>' : ''}
      ${dd !== null ? `<span class="pill ${dueClass(dd)}">${dd < 0 ? `${-dd}d overdue` : 'Due ' + fmtDate(c.dueDate)}</span>` : ''}
      ${(c.devices || []).length ? `<span class="pill">${c.devices.length} dev</span>` : ''}
      ${u.why.filter(([k, t]) => /Legal|Court/.test(t)).map(([k, t]) => `<span class="pill ${k}">${esc(t)}</span>`).join('')}
    </div>
    ${tt ? `<div class="progress" title="${td}/${tt} tasks done"><i style="width:${(td / tt) * 100}%"></i></div>` : ''}
  </div>`;
}
function wireBoard() {
  $$('.bcard').forEach((el) => {
    el.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', el.dataset.id); el.classList.add('dragging'); });
    el.addEventListener('dragend', () => el.classList.remove('dragging'));
  });
  $$('.col').forEach((col) => {
    col.addEventListener('dragover', (e) => { e.preventDefault(); col.classList.add('drag-over'); });
    col.addEventListener('dragleave', (e) => { if (!col.contains(e.relatedTarget)) col.classList.remove('drag-over'); });
    col.addEventListener('drop', async (e) => {
      e.preventDefault(); col.classList.remove('drag-over');
      const id = e.dataTransfer.getData('text/plain');
      const c = S.cases.find((x) => x.id === id);
      if (c && c.stage !== col.dataset.stage) {
        await saveCase(id, { stage: col.dataset.stage });
        toast(`${caseText(c)} → ${stageLabel(col.dataset.stage)}`);
      }
    });
  });
}
function prioSeg(action, cur, includeAll = true) {
  const opts = (includeAll ? [{ key: '', label: 'All' }] : []).concat(S.meta.priorities);
  return `<div class="seg prio">${opts.map((p) => `<button class="${cur === p.key ? 'on' : ''} ${p.key ? 'p-' + p.key : ''}" data-action="${action}" data-val="${p.key}">${esc(p.label)}</button>`).join('')}</div>`;
}

// ---------------------------------------------------------------------------- cases list
function caseMatches(c, q) {
  if (!q) return true;
  const hay = [c.title, c.localCaseNo, c.agencyCaseNo, c.labRequestNo, c.agency, c.caseAgent, c.offense, c.authorityRef, c.notes, c.disposition,
    ...(c.tags || []), ...(c.tools || []),
    ...(c.devices || []).flatMap((d) => [d.item, d.type, d.makeModel, d.serial, d.owner, d.hash, d.notes, ...(d.tools || []), ...devTasks(d).map((t) => t.text)]),
    ...(c.tasks || []).map((t) => t.text)].join(' ').toLowerCase();
  return q.toLowerCase().split(/\s+/).every((w) => hay.includes(w));
}
function viewCases() {
  const L = S.list;
  let rows = S.cases.filter((c) => caseMatches(c, L.q) && (!L.prio || c.priority === L.prio) && (!L.stage || c.stage === L.stage))
    .map((c) => ({ c, u: urgency(c) }));
  const key = {
    score: (r) => -r.u.score, title: (r) => caseText(r.c).toLowerCase(), prio: (r) => PRIO_ORDER[r.c.priority],
    stage: (r) => stageIdx(r.c.stage), due: (r) => r.c.dueDate || '9999', agency: (r) => (r.c.agency || '').toLowerCase(),
    updated: (r) => -(new Date(r.c.updated).getTime() || 0), received: (r) => r.c.receivedDate || '',
  }[L.sort] || ((r) => -r.u.score);
  rows.sort((a, b) => { const x = key(a), y = key(b); return (x < y ? -1 : x > y ? 1 : 0) * L.dir; });
  const th = (k, label) => `<th data-action="sort" data-key="${k}">${label}${L.sort === k ? (L.dir === 1 ? ' ↑' : ' ↓') : ''}</th>`;
  return `<div class="page-head"><div><h1>All Active Cases</h1><div class="sub">${S.cases.length} active · click a column to sort</div></div>
    <div class="actions"><button class="btn primary" data-action="new-case">${icon('plus')}New Case</button></div></div>
    <div class="filters">
      <input class="input" style="width:280px" placeholder="Filter…" value="${esc(L.q)}" data-input="list-q" data-fk="list-q">
      ${prioSeg('list-prio', L.prio)}
      <select class="input" data-change="list-stage"><option value="">All stages</option>${S.meta.stages.map((s) => `<option value="${s.key}" ${L.stage === s.key ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}</select>
    </div>
    <div class="card" style="padding:4px 6px">
    <table class="table"><thead><tr>
      ${th('score', 'Rank')}${th('title', 'Case')}${th('prio', 'Priority')}${th('stage', 'Stage')}${th('agency', 'Agency')}<th>Devices</th><th>Tasks</th>${th('due', 'Due')}${th('updated', 'Updated')}
    </tr></thead><tbody>
    ${rows.map(({ c, u }, i) => {
      const dd = daysUntil(c.dueDate); const tt = allTasksCount(c); const td = tt - openTasks(c).length;
      return `<tr data-action="open-case" data-id="${c.id}">
        <td class="muted">${L.sort === 'score' && L.dir === 1 ? i + 1 : ''}${c.pinned ? ' 📌' : ''}</td>
        <td><div class="row" style="gap:10px">${sigil(c, 30)}<div><div style="font-weight:600">${caseLabel(c)}</div><div class="muted" style="font-size:12px">${caseSub(c)}</div></div></div></td>
        <td>${prioPill(c.priority)}</td>
        <td>${esc(stageLabel(c.stage))}${c.onHold ? ' <span class="pill warn">Hold</span>' : ''}</td>
        <td>${esc(c.agency)}<div class="muted" style="font-size:12px">${esc(c.caseAgent)}</div></td>
        <td>${(c.devices || []).length || '<span class="faint">–</span>'}</td>
        <td>${tt ? `${td}/${tt}` : '<span class="faint">–</span>'}</td>
        <td>${dd !== null ? `<span class="pill ${dueClass(dd)}">${fmtDate(c.dueDate)}</span>` : '<span class="faint">–</span>'}</td>
        <td class="muted" style="font-size:12.5px">${fmtTs(c.updated)}</td></tr>`;
    }).join('') || `<tr><td colspan="9" class="empty">No matching cases.</td></tr>`}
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
  const ta = (key, label, hint) => `<div class="field"><label>${label}</label><textarea class="input" rows="8" data-setting="${key}">${esc((st[key] || []).join('\n'))}</textarea><span class="faint" style="font-size:12px">${hint}</span></div>`;
  return `<div class="page-head"><div><h1>Settings</h1><div class="sub">Pick lists and defaults. One item per line.</div></div>
    <div class="actions"><button class="btn primary" data-action="save-settings">${icon('check')}Save settings</button></div></div>
    <div class="card" style="margin-bottom:18px"><div class="grid2">
      <div class="field"><label>Examiner name</label><input class="input" data-setting-s="examiner" value="${esc(st.examiner)}" placeholder="Shown on summaries and stamped on log entries"></div>
      <div class="field"><label>Unit / Agency</label><input class="input" data-setting-s="unit" value="${esc(st.unit)}" placeholder="e.g. Digital Forensics Unit"></div>
    </div></div>
    <div class="grid2">
      <div class="card">${ta('tools', 'Forensic tools', 'Suggested when logging tools on a case or device.')}</div>
      <div class="card">${ta('deviceTypes', 'Device types', 'Suggested when adding devices.')}</div>
      <div class="card">${ta('taskTemplate', 'Case checklist (case-level work)', 'Added to new cases (optional) or via “Add case checklist”. Keep device work out of this — each device has its own tasks.')}</div>
      <div class="card">${ta('deviceTaskPresets', 'Device quick-add steps', 'One-tap buttons on every device, e.g. Photograph, Acquire / image, Verify hash. Add only the ones you are actually doing.')}</div>
      <div class="card">${ta('agencies', 'Outside agencies', 'Agencies you work with often. Ones you type on cases are suggested automatically too.')}</div>
    </div>
    <div class="card" style="margin-top:18px"><div class="section-title">Data & shortcuts · ${esc(S.meta.app)} v${esc(S.meta.version)}${S.meta.desktop ? ' (desktop app)' : ''}</div>
      <div class="row wrap" style="gap:10px"><span class="muted">Data folder:</span><span class="mono" style="color:var(--text)">${esc(S.meta.dataDir)}</span>
        <button class="btn sm" data-action="open-data-folder">${icon('folder')}Open</button>
        ${S.meta.desktop ? `<button class="btn sm" data-action="change-data-folder">Change…</button>` : ''}</div>
      <div class="muted" style="margin-top:8px">Back this folder up. ${S.meta.desktop ? 'You can move it to an encrypted drive or a backed-up network share with <b>Change…</b>.' : 'To keep it somewhere else, set the <span class="mono">CASETRACKER_DATA</span> environment variable.'}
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

// ---------------------------------------------------------------------------- case detail
function viewCase() {
  const c = S.current; if (!c) return '';
  const ro = isArchived(c);
  const tab = S.route.tab;
  const base = ro ? `#/archived/${c.id}` : `#/case/${c.id}`;
  const dis = ro ? 'disabled' : '';
  const stIdx = stageIdx(c.stage);
  const nOpen = caseOpenTasks(c).length;
  const dbox = (key, label, warn = 7) => {
    const d = ro ? null : daysUntil(c[key]); // countdowns mean nothing once a case is closed
    const cls = key === 'receivedDate' ? '' : dueClass(d, warn);
    const cd = d === null ? '' : key === 'receivedDate' ? `<span class="countdown ok">${d === 0 ? 'today' : -d + 'd ago'}</span>` : `<span class="countdown ${cls}">${d < 0 ? `${-d}d past` : rel(d)}</span>`;
    const rec = daysUntil(c.receivedDate);
    const ring = key === 'receivedDate'
      ? ringGauge(d === null ? null : -d, null, 'var(--accent)', 54, 'days').replace(/stroke-dasharray="[^"]*" transform/, 'stroke-dasharray="0 999" transform')
      : ringGauge(d, d === null ? 30 : Math.max(1, d - (rec ?? -14)), d === null ? 'var(--faint)' : heat(d), 54, d === null ? '' : d < 0 ? 'over' : 'days');
    return `<div class="date-box ${cls === 'ok' ? '' : cls}">${ring}<div class="db-r"><label>${label} ${cd}</label><input type="date" value="${esc(c[key])}" data-field="${key}" data-fk="f-${key}" ${dis}></div></div>`;
  };

  const hero = `
  ${ro ? `<div class="readonly-banner">${icon('archive').replace('<svg', '<svg width="18" height="18"')}<span>Archived ${fmtDate((c.archivedAt || '').slice(0, 10), true)} — read-only.${c.disposition ? ' Disposition: ' + esc(c.disposition) : ''}</span>
    <button class="btn sm" data-action="reopen-case">${icon('reopen')}Reopen case</button></div>` : ''}
  ${c.onHold && !ro ? `<div class="readonly-banner">${icon('pause').replace('<svg', '<svg width="18" height="18"')}<span><b>On hold.</b></span>
    <input class="input" style="max-width:420px" placeholder="Reason (waiting on warrant, passcode, lab, DA…)" value="${esc(c.holdReason)}" data-field="holdReason" data-fk="f-holdReason">
    <button class="btn sm" data-action="toggle-hold">${icon('play')}Resume</button></div>` : ''}
  <div class="case-hero hud" style="--pc:var(--p-${c.priority});--h:${caseHue(c)}">
    <div class="top">
      <div style="flex:1;min-width:300px">
        <a href="${ro ? '#/archive' : '#/cases'}" class="muted" style="font-size:12.5px;display:inline-flex;align-items:center;gap:3px">${icon('back').replace('<svg', '<svg width="14" height="14"')}${ro ? 'Archive' : 'All cases'}</a>
        <div class="hero-title">${sigil(c, 64, 'hero-sigil')}<div class="hero-id">
          ${leadNo(c) ? `<div class="hero-no">${esc(leadNo(c))}</div>` : ''}
          <input class="title-input" value="${esc(c.title)}" placeholder="Case name / description" data-field="title" data-fk="f-title" ${dis}></div></div>
        <div class="nums">
          ${c.localCaseNo && leadNo(c) !== c.localCaseNo ? `<span class="tag"><b>Local</b><span class="mono">${esc(c.localCaseNo)}</span></span>` : ''}
          ${c.agencyCaseNo && leadNo(c) !== c.agencyCaseNo ? `<span class="tag"><b>${esc(c.agency || 'Agency')}</b><span class="mono">${esc(c.agencyCaseNo)}</span></span>` : (c.agency ? `<span class="tag"><b>Agency</b>${esc(c.agency)}</span>` : '')}
          ${c.labRequestNo ? `<span class="tag"><b>Lab req</b><span class="mono">${esc(c.labRequestNo)}</span></span>` : ''}
          ${c.offense ? `<span class="tag">${esc(c.offense)}</span>` : ''}
        </div>
      </div>
      <div class="acts">
        ${ro ? '' : prioSeg('set-priority', c.priority, false)}
        ${ro ? '' : `<button class="btn ${c.pinned ? 'primary' : ''}" title="Pin to top of focus queue" data-action="toggle-pin">${icon('pin')}${c.pinned ? 'Pinned' : 'Pin'}</button>`}
        ${ro || c.onHold ? '' : `<button class="btn" data-action="toggle-hold" title="Put on hold">${icon('pause')}Hold</button>`}
      </div>
    </div>
    <div class="stepper">${S.meta.stages.map((s, i) => `<button class="step ${i < stIdx ? 'done' : ''} ${i === stIdx ? 'cur' : ''} ${c.onHold ? 'hold' : ''}" ${ro ? 'disabled' : `data-action="set-stage" data-val="${s.key}"`}>
      <div class="bub">${i < stIdx ? '✓' : i + 1}</div>${esc(s.label)}</button>`).join('')}</div>
    <div class="dates">${dbox('receivedDate', 'Received')}${dbox('dueDate', 'Due date')}${dbox('authorityExpires', 'Legal deadline', 10)}${dbox('courtDate', 'Court date', 14)}</div>
    <div class="row wrap" style="margin-top:16px;gap:8px">
      <button class="btn sm" data-action="open-folder">${icon('folder')}Open case folder</button>
      <button class="btn sm" data-action="summary">${icon('print')}Summary / print</button>
      <span class="grow"></span>
      ${ro ? '' : `<button class="btn sm danger ghost" data-action="delete-case">${icon('trash')}Delete</button>
      <button class="btn sm primary" data-action="archive-case">${icon('archive')}Close &amp; archive</button>`}
    </div>
  </div>
  <div class="tabs">
    ${[['overview', 'Overview'], ['devices', 'Devices', (c.devices || []).length], ['tasks', 'Case tasks', nOpen], ['log', 'Case Log', S.log.length]]
      .map(([k, l, n]) => `<a class="tab ${tab === k ? 'on' : ''}" href="${base}/${k}">${l}${n !== undefined ? `<span class="c">${n}</span>` : ''}</a>`).join('')}
  </div>`;

  const body = { overview: caseOverview, devices: caseDevices, tasks: caseTasks, log: caseLog }[tab] || caseOverview;
  return hero + body(c, ro);
}

function caseOverview(c, ro) {
  const dis = ro ? 'disabled' : '';
  const f = (key, label, ph = '', list = '') => `<div class="field"><label>${label}</label><input class="input" value="${esc(c[key])}" placeholder="${esc(ph)}" data-field="${key}" data-fk="f-${key}" ${list ? `list="${list}"` : ''} ${dis}></div>`;
  const devTools = (c.devices || []).flatMap((d) => d.tools || []).filter((t) => !(c.tools || []).includes(t));
  const ot = sortTasks(caseOpenTasks(c));
  const devs = (c.devices || []).slice().sort((a, b) => cmpKeys(devSortKey(c, a), devSortKey(c, b)));
  const benchN = devs.filter((d) => d.bench).length, doneN = devs.filter((d) => DONE_DEV.includes(d.status)).length;
  const showDevs = devs.filter((d) => d.bench || devOpenTasks(d).length).slice(0, 8);
  return `<div class="case-grid">
    <div style="display:flex;flex-direction:column;gap:18px;min-width:0">
      <div class="card"><div class="card-head"><h3>Case Information</h3></div>
        <div class="grid2">
          ${f('localCaseNo', 'Local case #', 'Your agency #')}${f('labRequestNo', 'Lab request #', 'Optional')}
          ${f('agency', 'Outside agency', 'Requesting agency', 'dl-agencies')}${f('agencyCaseNo', 'Agency case #', "Their case / report #")}
          ${f('caseAgent', 'Case agent / requestor', 'Name')}${f('agentContact', 'Agent contact', 'Phone / email')}
          ${f('offense', 'Offense / case type', 'e.g. CSAM, Homicide, Fraud')}
          <div class="field"><label>Tags</label>${chipsInput('tags', c.tags, 'dl-tags', ro, 'Add tag + Enter')}</div>
        </div></div>
      <div class="card"><div class="card-head"><h3>Legal Authority</h3><span class="hint">Deadline is tracked in the date strip above</span></div>
        <div class="grid2">
          <div class="field"><label>Type</label><select class="input" data-field="legalAuthority" ${dis}><option value="">—</option>
            ${S.meta.legalTypes.map((t) => `<option ${c.legalAuthority === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></div>
          ${f('authorityRef', 'Reference', 'Warrant #, signing judge, consent form…')}
        </div></div>
      <div class="card"><div class="card-head"><h3>Tools Used</h3><span class="hint">Case-level. Tools logged on devices roll up automatically.</span></div>
        ${chipsInput('tools', c.tools, 'dl-tools', ro, 'Add tool + Enter')}
        ${devTools.length ? `<div class="row wrap" style="margin-top:10px;gap:6px"><span class="muted" style="font-size:12px">From devices:</span>${[...new Set(devTools)].map((t) => `<span class="pill accent">${esc(t)}</span>`).join('')}</div>` : ''}
      </div>
      <div class="card"><div class="card-head"><h3>Working Notes</h3><span class="hint">Scratchpad — edits are noted in the log. Use the Case Log for formal, timestamped entries.</span></div>
        <textarea class="input" rows="9" data-field="notes" data-fk="f-notes" placeholder="Passcodes tried, what the agent is looking for, keywords, timeline notes…" ${dis}>${esc(c.notes)}</textarea></div>
    </div>
    <div style="display:flex;flex-direction:column;gap:18px;min-width:0">
      <div class="card"><div class="card-head"><h3>Case Tasks</h3><span class="hint">case-level</span><span class="right"><a class="btn sm ghost" href="#/${ro ? 'archived' : 'case'}/${c.id}/tasks">All →</a></span></div>
        ${ro ? '' : addTaskForm(true)}
        ${ot.map((t) => taskRow(t, c, false, ro)).join('') || '<div class="empty" style="padding:14px">No open tasks.</div>'}</div>
      <div class="card"><div class="card-head"><h3>Devices</h3><span class="hint">${devs.length} total · ${benchN} on bench · ${doneN} done</span><span class="right"><a class="btn sm ghost" href="#/${ro ? 'archived' : 'case'}/${c.id}/devices">All →</a></span></div>
        ${showDevs.map((d) => { const nt = sortTasks(devOpenTasks(d))[0]; return `<div class="task-row" style="cursor:pointer;align-items:center" data-action="open-device" data-id="${c.id}" data-dev="${d.id}">
          <span style="color:${d.bench ? 'var(--p-high)' : 'var(--accent)'};display:flex">${d.bench ? '⚡' : icon(deviceIcon(d.type)).replace('<svg', '<svg width="18" height="18"')}</span>
          <div class="txt"><b>${esc(devName(d))}</b> <span class="muted">${esc(d.makeModel || '')}</span>${nt ? `<div class="faint" style="font-size:12px">Next: ${esc(nt.text)}</div>` : ''}</div>
          <span class="pill ${devPillCls(d.status)}">${esc(devStatusLabel(d.status))}</span></div>`; }).join('')
          || `<div class="empty" style="padding:14px">${devs.length ? 'Nothing on the bench or in progress. Open the Devices tab to start one.' : 'No devices yet.'}</div>`}
        ${ro ? '' : `<button class="btn sm" style="margin-top:8px" data-action="add-device">${icon('plus')}Add device</button>`}</div>
      <div class="card"><div class="card-head"><h3>Recent Activity</h3><span class="right"><a class="btn sm ghost" href="#/${ro ? 'archived' : 'case'}/${c.id}/log">Full log →</a></span></div>
        ${ro ? '' : noteComposer(true)}
        ${S.log.slice(-6).reverse().map((l) => `<div style="padding:6px 0;border-bottom:1px solid var(--border);font-size:13px">
          <div class="${l.type === 'note' ? '' : 'muted'}" style="white-space:pre-wrap;overflow-wrap:anywhere">${l.type === 'note' ? '📝 ' : ''}${esc(l.text)}</div>
          <div class="faint" style="font-size:11.5px">${fmtTs(l.ts)}</div></div>`).join('')}</div>
    </div>
  </div>`;
}
const devPillCls = (s) => ({ analyzed: 'ok', returned: 'ok', unable: 'bad', acquiring: 'warn', processing: 'warn', acquired: 'accent' }[s] || '');

function addTaskForm(compact) {
  return `<form class="row" style="margin-bottom:10px;gap:6px" data-form="add-task">
    <input class="input" name="text" placeholder="Add a task…" data-fk="new-task${compact ? '-c' : ''}" required>
    ${compact ? '' : `<input class="input" type="date" name="due" style="width:160px" title="Due date">
    <label class="btn" title="Flag as important" style="gap:5px"><input type="checkbox" name="flag" style="accent-color:var(--p-critical)">⚑</label>`}
    <button class="btn primary" type="submit">${icon('plus')}</button></form>`;
}
function noteComposer(compact) {
  return `<form data-form="add-note" style="margin-bottom:12px">
    <textarea class="input" name="text" rows="${compact ? 2 : 3}" placeholder="Add a log entry… (Ctrl+Enter to save)" data-fk="note${compact ? '-c' : ''}" style="min-height:${compact ? 56 : 80}px"></textarea>
    <div class="row" style="margin-top:6px"><span class="faint" style="font-size:12px">${compact ? '' : 'Log entries are permanent and timestamped — add a correction entry rather than editing.'}</span><span class="grow"></span>
    <button class="btn sm primary" type="submit">${icon('note')}Add entry</button></div></form>`;
}

// Devices are worked one at a time: each has its own tasks, priority, due date and an "on my bench" flag.
function devSortKey(c, d) {
  const nd = devOpenTasks(d).map((t) => daysUntil(t.due)).concat([daysUntil(d.due)]).filter((x) => x !== null);
  return [d.bench ? 0 : 1, DONE_DEV.includes(d.status) ? 1 : 0, -(PRIO_W[devPrio(c, d)] ?? 30), nd.length ? Math.min(...nd) : 9999, String(d.item || '').padStart(6, '0')];
}
const cmpKeys = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1; return 0; };
function devMatches(d, q) {
  if (!q) return true;
  return [d.item, d.type, d.makeModel, d.serial, d.owner, d.hash, ...(d.tools || []), ...devTasks(d).map((t) => t.text)].join(' ').toLowerCase().includes(q);
}
function caseDevices(c, ro) {
  const devs = c.devices || [];
  const f = S.devFilter || 'all', q = (S.devQ || '').trim().toLowerCase();
  const isDone = (d) => DONE_DEV.includes(d.status);
  const groups = {
    all: () => true,
    bench: (d) => d.bench,
    open: (d) => !isDone(d) && devOpenTasks(d).length,
    idle: (d) => !isDone(d) && !devOpenTasks(d).length,
    done: isDone,
  };
  const n = Object.fromEntries(Object.entries(groups).map(([k, fn]) => [k, devs.filter(fn).length]));
  const list = devs.filter(groups[f] || groups.all).filter((d) => devMatches(d, q)).sort((a, b) => cmpKeys(devSortKey(c, a), devSortKey(c, b)));
  const segs = [['all', 'All'], ['bench', '⚡ On bench'], ['open', 'Open work'], ['idle', 'Not started'], ['done', 'Done']];
  const head = `<div class="dv-head">
      <div class="seg">${segs.map(([k, l]) => `<button class="${f === k ? 'on' : ''}" data-action="dev-filter" data-val="${k}">${l}<span class="c">${n[k]}</span></button>`).join('')}</div>
      <div class="dv-search">${icon('search')}<input class="input" placeholder="Find item #, model, serial…" value="${esc(S.devQ || '')}" data-devq data-fk="devq"></div>
      <span class="grow"></span>
      ${devs.length ? `<button class="btn sm ghost" data-action="toggle-emap">${S.showEmap ? 'Hide' : 'Show'} evidence map</button>` : ''}
      ${ro ? '' : `<button class="btn primary" data-action="add-device">${icon('plus')}Add device</button>`}</div>`;
  if (!devs.length) return head + `<div class="card empty" style="padding:50px"><div class="big">📱</div>No devices logged yet.${ro ? '' : `<div style="margin-top:14px"><button class="btn primary" data-action="add-device">${icon('plus')}Add the first device</button></div>`}</div>`;
  return head
    + (S.showEmap ? `<div class="card hud" style="margin-bottom:16px;padding:10px 18px"><div class="card-head" style="margin:6px 0 0"><h3>Evidence Map</h3><span class="hint">click an item to open it</span></div>${evidenceGraph(c, ro)}</div>` : '')
    + `<div class="dv-list">${list.map((d) => devRow(c, d, ro)).join('') || `<div class="empty" style="padding:30px">No devices match.</div>`}</div>`;
}
function devRow(c, d, ro) {
  const open = S.devOpen === d.id;
  const pr = devPrio(c, d);
  const all = devTasks(d), ot = sortTasks(devOpenTasks(d)), done = all.length - ot.length;
  const nt = ot[0], ntd = nt && nt.due ? daysUntil(nt.due) : null, dd = daysUntil(d.due);
  const isDone = DONE_DEV.includes(d.status);
  return `<div class="dv ${open ? 'open' : ''} ${d.bench ? 'bench' : ''} ${isDone ? 'finished' : ''}" style="--pc:var(--p-${pr})">
    <div class="dv-row" data-action="dev-expand" data-dev="${d.id}">
      <button class="dv-bench ${d.bench ? 'on' : ''}" ${ro ? 'disabled' : `data-action="dev-bench" data-dev="${d.id}"`} title="${d.bench ? 'On my bench — click to take off' : 'Put on my bench (working on it now)'}">⚡</button>
      <span class="dv-ico">${icon(deviceIcon(d.type))}</span>
      <div class="dv-id"><b>${esc(devName(d))}</b><span>${esc(devDesc(d) || d.type || '')}</span></div>
      <div class="dv-next">${nt ? `<span class="faint">Next</span> ${nt.flag ? '<span class="flag">⚑</span>' : ''}${esc(nt.text)}${ntd !== null ? ` <span class="pill ${dueClass(ntd, 3)}">${ntd < 0 ? `${-ntd}d over` : rel(ntd)}</span>` : ''}`
        : `<span class="faint">${isDone ? 'Complete' : all.length ? 'All tasks done' : 'No tasks yet'}</span>`}</div>
      <div class="dv-due">${dd !== null && !isDone ? `<span class="pill ${dueClass(dd, 3)}">Due ${dd < 0 ? `${-dd}d ago` : rel(dd)}</span>` : ''}</div>
      <div class="dv-prog" title="${done} of ${all.length} tasks done"><i style="width:${all.length ? (done / all.length) * 100 : 0}%"></i><span>${done}/${all.length}</span></div>
      <span class="pill p-${pr} dv-pr"><span class="dot"></span>${esc(prioLabel(pr))}</span>
      <span class="pill ${devPillCls(d.status)} dv-st">${esc(devStatusLabel(d.status))}</span>
      <span class="dv-chev">${open ? '▾' : '▸'}</span>
    </div>
    ${open ? devBody(c, d, ro) : ''}
  </div>`;
}
function devBody(c, d, ro) {
  const dis = ro ? 'disabled' : '';
  const ot = sortTasks(devOpenTasks(d));
  const doneT = devTasks(d).filter((t) => t.done).map((t) => ({ ...t, _dev: d.id })).sort((a, b) => (b.completedAt || '').localeCompare(a.completedAt || ''));
  const have = new Set(devTasks(d).map((t) => t.text.toLowerCase()));
  const presets = (S.settings.deviceTaskPresets || []).filter((p) => !have.has(p.toLowerCase()));
  const kv = [['Serial/IMEI', d.serial], ['Owner/source', d.owner], ['Lock state', d.lockState], ['Acquisition', d.acquisition], ['Capacity', d.storage], ['Tools', (d.tools || []).join(', ')], ['Hash', d.hash]]
    .filter(([, v]) => v).map(([k, v]) => `<span>${k}</span><span class="${k === 'Hash' || k === 'Serial/IMEI' ? 'mono' : ''}">${esc(v)}</span>`).join('');
  return `<div class="dv-body">
    <div class="dv-tasks">
      <div class="section-title">Tasks for ${esc(devName(d))}</div>
      ${ro ? '' : `<form class="row" style="gap:6px;margin-bottom:8px" data-form="add-task" data-dev="${d.id}">
        <input class="input" name="text" placeholder="Add a task for this device…" data-fk="dt-${d.id}" required>
        <input class="input" type="date" name="due" style="width:150px" title="Due date">
        <label class="btn" title="Flag as important" style="gap:5px"><input type="checkbox" name="flag" style="accent-color:var(--p-critical)">⚑</label>
        <button class="btn primary" type="submit">${icon('plus')}</button></form>
      ${presets.length ? `<div class="dv-presets"><span class="faint">Quick add:</span>${presets.map((p) => `<button class="chip-btn" data-action="dev-preset" data-dev="${d.id}" data-val="${esc(p)}">+ ${esc(p)}</button>`).join('')}</div>` : ''}`}
      ${ot.map((t) => taskRow(t, c, false, ro, false)).join('') || `<div class="faint" style="padding:10px 2px;font-size:13px">No open tasks for this device.</div>`}
      ${doneT.length ? `<div class="section-title" style="margin-top:12px">Done · ${doneT.length}</div>${doneT.map((t) => taskRow(t, c, false, ro, false)).join('')}` : ''}
    </div>
    <div class="dv-side">
      <div class="field"><label>Priority</label><div class="seg prio">${S.meta.priorities.map((p) => `<button class="p-${p.key} ${devPrio(c, d) === p.key ? 'on' : ''}" ${ro ? 'disabled' : `data-action="dev-prio" data-dev="${d.id}" data-val="${p.key}"`}>${esc(p.label)}</button>`).join('')}</div>
        ${!d.priority ? '<span class="faint" style="font-size:11.5px">Following the case priority</span>' : ''}</div>
      <div class="grid2" style="gap:10px">
        <div class="field"><label>Device due date</label><input class="input" type="date" value="${esc(d.due || '')}" data-devfield="due" data-dev="${d.id}" data-fk="dd-${d.id}" ${dis}></div>
        <div class="field"><label>Status</label><select class="input" data-devfield="status" data-dev="${d.id}" ${dis}>${S.meta.deviceStatuses.map((o) => `<option value="${o.key}" ${(d.status || 'received') === o.key ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></div>
      </div>
      ${kv ? `<div class="kv" style="margin-top:4px">${kv}</div>` : ''}
      ${d.notes ? `<div class="muted" style="font-size:12.5px;margin-top:8px;white-space:pre-wrap">${esc(d.notes)}</div>` : ''}
      <div class="row" style="margin-top:12px;gap:8px">
        <button class="btn sm" data-action="edit-device" data-dev="${d.id}">${icon('edit')}${ro ? 'View details' : 'Edit details'}</button>
        ${ro ? '' : `<button class="btn sm ${d.bench ? 'primary' : ''}" data-action="dev-bench" data-dev="${d.id}">⚡ ${d.bench ? 'On my bench' : 'Put on bench'}</button>`}
      </div>
    </div>
  </div>`;
}

function caseTasks(c, ro) {
  const open = sortTasks(caseOpenTasks(c));
  const done = (c.tasks || []).filter((t) => t.done).sort((a, b) => (b.completedAt || '').localeCompare(a.completedAt || ''));
  const devOpen = (c.devices || []).reduce((n, d) => n + devOpenTasks(d).length, 0);
  return `<div class="card" style="max-width:900px">
    <div class="muted" style="font-size:12.5px;margin-bottom:12px">Case-level work — legal, report, review, delivery. Device work lives on each device${devOpen ? ` (<a href="#/${ro ? 'archived' : 'case'}/${c.id}/devices">${devOpen} open device task${devOpen > 1 ? 's' : ''} →</a>)` : ''}.</div>
    ${ro ? '' : `<div class="row" style="gap:8px;align-items:flex-start"><div class="grow">${addTaskForm(false)}</div>
      <button class="btn" data-action="add-template" title="Adds your case checklist from Settings">${icon('list')}Add case checklist</button></div>`}
    <div class="section-title" style="margin-top:6px">Open · ${open.length}</div>
    ${open.map((t) => taskRow(t, c, false, ro)).join('') || '<div class="empty" style="padding:14px">All tasks done.</div>'}
    ${done.length ? `<div class="section-title" style="margin-top:18px;cursor:pointer" data-action="toggle-done">${S.showDone ? '▾' : '▸'} Completed · ${done.length}</div>
      ${S.showDone ? done.map((t) => taskRow(t, c, false, ro)).join('') : ''}` : ''}
  </div>`;
}

function caseLog(c, ro) {
  const f = S.logFilter;
  const items = S.log.filter((l) => f === 'all' || (f === 'note' ? l.type === 'note' : l.type !== 'note')).slice().reverse();
  let out = `<div class="card" style="max-width:1000px">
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
  } catch (e) { toast(e.message, true); render(); }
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
  await saveCase(caseId, { tasks });
}
const taskList = (c, devId) => (devId ? devTasks(findDev(c, devId) || {}) : c.tasks || []);
async function saveDevice(c, devId, patch) {
  const devices = clone(c.devices || []), d = devices.find((x) => x.id === devId); if (!d) return;
  Object.assign(d, patch);
  return saveCase(c.id, { devices });
}
function templateTasks() {
  return (S.settings.taskTemplate || []).filter(Boolean).map((text) => ({ id: uid(), text, done: false, created: new Date().toISOString() }));
}

// ---------------------------------------------------------------------------- modals
function openModal({ title, body, foot, size = '', onSubmit, state }) {
  S.modal = { onSubmit, state: state || {} };
  $('#modalRoot').innerHTML = `<div class="modal-bg" data-action="modal-bg"><form class="modal ${size}" data-form="modal" autocomplete="off">
    <div class="modal-head"><h2>${title}</h2><span class="grow"></span><button type="button" class="btn icon ghost" data-action="close-modal">${icon('x')}</button></div>
    <div class="modal-body">${body}</div>
    <div class="modal-foot">${foot || `<button type="button" class="btn" data-action="close-modal">Cancel</button><button type="submit" class="btn primary">Save</button>`}</div>
  </form>${datalists()}</div>`;
  const first = $('#modalRoot [autofocus]') || $('#modalRoot .modal-body input, #modalRoot .modal-body textarea');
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
      <div class="field"><label>Offense / case type</label><input class="input" name="offense"></div>
      <div class="field span2"><label>Case name / description</label><input class="input" name="title" placeholder="e.g. Doe – Child Exploitation  (shown next to the case #)"></div>
      <div class="field"><label>Case agent / requestor</label><input class="input" name="caseAgent"></div>
      <div class="field"><label>Agent contact</label><input class="input" name="agentContact"></div>
      <div class="field span2"><label>Priority</label><div class="row wrap" style="gap:6px">${pr}</div></div>
      <div class="field"><label>Received</label><input class="input" type="date" name="receivedDate" value="${isoDay(todayD())}"></div>
      <div class="field"><label>Due date</label><input class="input" type="date" name="dueDate"></div>
      <div class="field"><label>Legal authority</label><select class="input" name="legalAuthority"><option value="">—</option>${S.meta.legalTypes.map((t) => `<option>${esc(t)}</option>`).join('')}</select></div>
      <div class="field"><label>Legal deadline <span class="faint" style="text-transform:none;letter-spacing:0">(e.g. warrant execution)</span></label><input class="input" type="date" name="authorityExpires"></div>
      <label class="span2 row" style="gap:8px;cursor:pointer"><input type="checkbox" name="template" checked style="accent-color:var(--accent)"> Add my case checklist (${(S.settings.taskTemplate || []).length} case-level tasks — edit in Settings)</label>
    </div>`,
    foot: `<button type="button" class="btn" data-action="close-modal">Cancel</button><button type="submit" class="btn primary">${icon('plus')}Create case</button>`,
    onSubmit: async (fd) => {
      const data = Object.fromEntries(fd.entries());
      const useTpl = !!data.template; delete data.template;
      if (useTpl) data.tasks = templateTasks();
      if (!data.title && !data.localCaseNo && !data.agencyCaseNo) { toast('Give it at least a title or a case number.', true); return; }
      const c = await api('POST', 'cases', data);
      closeModal();
      S.cases.push(c);
      toast('Case created');
      location.hash = `#/case/${c.id}/overview`;
    },
  });
}

function deviceModal(devId) {
  const c = S.current; const ro = isArchived(c);
  const d = devId ? clone((c.devices || []).find((x) => x.id === devId)) : { id: uid(), status: 'received', tools: [], tasks: [], lockState: 'Unknown' };
  if (!d) return;
  const v = (k) => esc(d[k] || '');
  const dis = ro ? 'disabled' : '';
  const sel = (name, opts, cur) => `<select class="input" name="${name}" ${dis}>${opts.map((o) => typeof o === 'string' ? `<option ${cur === o ? 'selected' : ''}>${esc(o)}</option>` : `<option value="${o.key}" ${cur === o.key ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
  const nextItem = (c.devices || []).length + 1;
  openModal({
    title: devId ? `Device — ${esc(d.item ? 'Item ' + d.item : d.type || '')}` : 'Add Device',
    state: { tools: d.tools || [] },
    body: `<div class="grid3">
      <div class="field"><label>Evidence item #</label><input class="input" name="item" value="${devId ? v('item') : nextItem}" ${dis} autofocus></div>
      <div class="field"><label>Device type</label><input class="input" name="type" value="${v('type')}" list="dl-devtypes" ${dis} placeholder="Mobile Phone…"></div>
      <div class="field"><label>Make / model</label><input class="input" name="makeModel" value="${v('makeModel')}" ${dis} placeholder="Apple iPhone 15 Pro"></div>
      <div class="field"><label>Serial / IMEI</label><input class="input mono" name="serial" value="${v('serial')}" ${dis}></div>
      <div class="field"><label>Owner / source</label><input class="input" name="owner" value="${v('owner')}" ${dis} placeholder="Suspect, victim, location…"></div>
      <div class="field"><label>Capacity</label><input class="input" name="storage" value="${v('storage')}" ${dis} placeholder="256 GB"></div>
      <div class="field"><label>Status</label>${sel('status', S.meta.deviceStatuses, d.status)}</div>
      <div class="field"><label>Priority</label>${sel('priority', [{ key: '', label: `Same as case (${prioLabel(c.priority)})` }].concat(S.meta.priorities), d.priority || '')}</div>
      <div class="field"><label>Device due date</label><input class="input" type="date" name="due" value="${v('due')}" ${dis}></div>
      <div class="field"><label>Lock state</label>${sel('lockState', S.meta.lockStates, d.lockState)}</div>
      <div class="field"><label>Acquisition type</label>${sel('acquisition', [''].concat(S.meta.acqTypes), d.acquisition)}</div>
      <div class="field span3"><label>Tools used on this device</label>${chipsInput('tools', d.tools, 'dl-tools', ro, 'Add tool + Enter')}</div>
      <div class="field span3"><label>Hash value(s)</label><input class="input mono" name="hash" value="${v('hash')}" ${dis} placeholder="SHA-256 / MD5 of extraction or image"></div>
      <div class="field span3"><label>Notes</label><textarea class="input" name="notes" rows="3" ${dis} placeholder="Condition, damage, SIM/SD present, passcode attempts…">${v('notes')}</textarea></div>
    </div>`,
    foot: ro ? `<button type="button" class="btn" data-action="close-modal">Close</button>` :
      `${devId ? `<button type="button" class="btn danger ghost" data-action="delete-device" data-dev="${d.id}" style="margin-right:auto">${icon('trash')}Remove device</button>` : ''}
       <button type="button" class="btn" data-action="close-modal">Cancel</button><button type="submit" class="btn primary">${devId ? 'Save device' : 'Add device'}</button>`,
    onSubmit: async (fd) => {
      if (ro) return closeModal();
      const nd = { ...d, ...Object.fromEntries(fd.entries()), tools: S.modal.state.tools };
      const devices = clone(c.devices || []);
      const i = devices.findIndex((x) => x.id === nd.id);
      if (i >= 0) devices[i] = nd; else { devices.push(nd); S.devOpen = nd.id; }
      closeModal();
      await saveCase(c.id, { devices });
      toast(devId ? 'Device updated' : 'Device added');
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
      closeModal();
      await mutateTasks(caseId, (ts) => { const x = ts.find((y) => y.id === taskId); x.text = fd.get('text').trim() || x.text; x.due = fd.get('due') || ''; x.flag = !!fd.get('flag'); }, devId);
    },
  });
}

function archiveModal() {
  const c = S.current;
  const open = openTasks(c).length;
  const devOpen = (c.devices || []).filter((d) => !DONE_DEV.includes(d.status)).length;
  const warn = [open ? `${open} open task${open > 1 ? 's' : ''}` : '', devOpen ? `${devOpen} device${devOpen > 1 ? 's' : ''} not marked complete` : ''].filter(Boolean);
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
    case 'toggle-theme': {
      const light = document.documentElement.classList.toggle('light');
      localStorage.setItem('theme', light ? 'light' : 'dark');
      $('#themeLabel').textContent = light ? 'Dark mode' : 'Light mode';
      return;
    }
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
    case 'radar-mode': localStorage.setItem('radarMode', el.dataset.val); return render();
    case 'lead-number': S.settings.leadNumber = el.dataset.val; S.settings = await api('PUT', 'settings', { leadNumber: el.dataset.val }); toast(el.dataset.val === 'agency' ? 'Leading with agency case #' : 'Leading with local case #'); return render();
    case 'motion': localStorage.setItem('motion', el.dataset.val); document.documentElement.classList.toggle('no-motion', el.dataset.val === 'off'); toast(el.dataset.val === 'off' ? 'Animations off' : 'Animations on'); return render();
    case 'toggle-all-tasks': S.showAllTasks = !S.showAllTasks; return render();
    case 'toggle-done': S.showDone = !S.showDone; return render();
    case 'board-prio': S.board.prio = el.dataset.val; return render();
    case 'list-prio': S.list.prio = el.dataset.val; return render();
    case 'sort': { const k = el.dataset.key; if (S.list.sort === k) S.list.dir *= -1; else { S.list.sort = k; S.list.dir = 1; } return render(); }
    case 'log-filter': S.logFilter = el.dataset.val; return render();
    case 'save-settings': {
      const s = {};
      $$('[data-setting]').forEach((t) => { s[t.dataset.setting] = t.value.split('\n').map((x) => x.trim()).filter(Boolean); });
      $$('[data-setting-s]').forEach((t) => { s[t.dataset.settingS] = t.value.trim(); });
      S.settings = await api('PUT', 'settings', s);
      $('#brandSub').textContent = S.settings.unit || 'Digital Forensics';
      toast('Settings saved');
      return render();
    }

    // task actions (work from dashboard or case)
    case 'toggle-task': {
      const done = el.checked;
      return mutateTasks(el.dataset.case, (ts) => { const t = ts.find((x) => x.id === el.dataset.task); t.done = done; t.completedAt = done ? new Date().toISOString() : null; }, el.dataset.dev);
    }
    case 'complete-task': {
      const t = taskList(getCase(el.dataset.case), el.dataset.dev).find((x) => x.id === el.dataset.task);
      await mutateTasks(el.dataset.case, (ts) => { const x = ts.find((y) => y.id === el.dataset.task); x.done = true; x.completedAt = new Date().toISOString(); }, el.dataset.dev);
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
    case 'open-device': S.devOpen = el.dataset.dev; S.devFilter = 'all'; location.hash = `#/case/${el.dataset.id}/devices`; return;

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
    case 'set-stage': return saveCase(c.id, { stage: el.dataset.val });
    case 'set-priority': return saveCase(c.id, { priority: el.dataset.val });
    case 'toggle-pin': return saveCase(c.id, { pinned: !c.pinned });
    case 'toggle-hold': return saveCase(c.id, c.onHold ? { onHold: false } : { onHold: true });
    case 'open-folder': return api('POST', `cases/${c.id}/open-folder`).catch((x) => toast(x.message, true));
    case 'summary': return api('POST', `cases/${c.id}/open-summary`).then(() => toast('Summary opened in your browser — print or save as PDF from there')).catch((x) => toast(x.message, true));
    case 'add-device': return deviceModal(null);
    case 'dev-expand': if (e.target.closest('[data-action]') !== el) return; S.devOpen = S.devOpen === el.dataset.dev ? null : el.dataset.dev; return render();
    case 'dev-filter': S.devFilter = el.dataset.val; return render();
    case 'toggle-emap': S.showEmap = !S.showEmap; return render();
    case 'dev-bench': { const d = findDev(c, el.dataset.dev); await saveDevice(c, d.id, { bench: !d.bench }); return toast(d.bench ? `${devName(d)} off the bench` : `⚡ ${devName(d)} is on your bench`); }
    case 'dev-prio': { const d = findDev(c, el.dataset.dev); return saveDevice(c, d.id, { priority: el.dataset.val === c.priority && !d.priority ? '' : el.dataset.val }); }
    case 'dev-preset': return mutateTasks(c.id, (ts) => ts.push({ id: uid(), text: el.dataset.val, done: false, due: '', flag: false, created: new Date().toISOString() }), el.dataset.dev);
    case 'edit-device': return deviceModal(el.dataset.dev);
    case 'delete-device': {
      const d = c.devices.find((x) => x.id === el.dataset.dev);
      closeModal();
      if (await confirmModal('Remove device?', `Remove <b>${esc(d.item ? 'Item ' + d.item : d.type)}</b> ${esc(d.makeModel || '')} from this case? The removal is recorded in the log.`, 'Remove', true)) {
        await saveCase(c.id, { devices: c.devices.filter((x) => x.id !== d.id) });
        toast('Device removed');
      }
      return;
    }
    case 'add-template': {
      const existing = new Set((c.tasks || []).map((t) => t.text));
      const add = templateTasks().filter((t) => !existing.has(t.text));
      if (!add.length) return toast('Checklist tasks are already on this case');
      await saveCase(c.id, { tasks: [...(c.tasks || []), ...add] });
      return toast(`Added ${add.length} tasks`);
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
document.addEventListener('focusout', (e) => { if (e.target.type === 'date') { if (e.target.dataset.devfield) commitDevField(e.target); else commitField(e.target); } });
document.addEventListener('input', (e) => { if (e.target.dataset && e.target.dataset.devq !== undefined) { S.devQ = e.target.value; render(); } });
document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset.field && !(el.type === 'date' && document.activeElement === el)) commitField(el);
  if (el.dataset.devfield && !(el.type === 'date' && document.activeElement === el)) commitDevField(el);
  if (el.dataset.change === 'list-stage') { S.list.stage = el.value; render(); }
});
document.addEventListener('keydown', (e) => {
  const el = e.target;
  if (el.dataset && el.dataset.field && el.tagName === 'INPUT' && e.key === 'Enter') { el.blur(); return; }
  // chips: Enter or comma adds
  const chips = el.closest && el.closest('[data-chips]');
  if (chips && el.tagName === 'INPUT' && (e.key === 'Enter' || e.key === ',')) {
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
  const val = raw.replace(/,$/, '').trim(); if (!val) return;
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
    if (kind === 'modal' && S.modal && S.modal.onSubmit) return await S.modal.onSubmit(new FormData(form));
    if (kind === 'add-task' && S.current) {
      const fd = new FormData(form);
      const text = (fd.get('text') || '').trim(); if (!text) return;
      const t = { id: uid(), text, done: false, due: fd.get('due') || '', flag: !!fd.get('flag'), created: new Date().toISOString() };
      form.reset();
      if (form.dataset.dev) await mutateTasks(S.current.id, (ts) => ts.push(t), form.dataset.dev);
      else await saveCase(S.current.id, { tasks: [...(S.current.tasks || []), t] });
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
  $('#themeLabel').textContent = document.documentElement.classList.contains('light') ? 'Dark mode' : 'Light mode';
  $('#todayLabel').textContent = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  Plexus.start();
  window.addEventListener('hashchange', onRoute);
  // refresh when returning to the tab (e.g. after editing files elsewhere) and at midnight-ish for countdowns
  window.addEventListener('focus', async () => { if (!S.modal && !['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) { await refreshLists(); if (S.route.name !== 'case' && S.route.name !== 'archived') render(); } });
  onRoute();
})();
