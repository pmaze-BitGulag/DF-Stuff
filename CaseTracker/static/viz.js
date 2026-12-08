'use strict';
/* DF Case Tracker — visual layer: case sigils, the Case Radar, background network,
   deadline runway, countdown rings and evidence graphs. No dependencies.
   Uses helpers from app.js (daysUntil, urgency, stageIdx, ...) at call time. */

// ---------------------------------------------------------------------------- motion preference
const Motion = {
  get on() {
    if (localStorage.getItem('motion') === 'off') return false;
    return !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  },
};
const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const PRIO_COLOR = () => ({ critical: cssVar('--p-critical'), high: cssVar('--p-high'), medium: cssVar('--p-medium'), low: cssVar('--p-low') });

// ---------------------------------------------------------------------------- deterministic randomness
function hashStr(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function seeded(seed) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const caseHue = (c) => hashStr(c.id || c.title || 'x') % 360;
const caseColor = (c, l = 62) => `hsl(${caseHue(c)} 90% ${l}%)`;

// ---------------------------------------------------------------------------- case sigil
const _sigilCache = new Map();
function polyPts(n, r, rot) {
  const pts = [];
  for (let i = 0; i < n; i++) { const a = rot + (i / n) * Math.PI * 2; pts.push(`${(Math.cos(a) * r).toFixed(2)},${(Math.sin(a) * r).toFixed(2)}`); }
  return pts.join(' ');
}
/** A unique geometric emblem for a case: same case → same sigil, everywhere. */
function sigil(c, size = 28, cls = '') {
  const key = c.id + '|' + size + '|' + cls;
  if (_sigilCache.has(key)) return _sigilCache.get(key);
  const r = seeded(hashStr(c.id || 'x'));
  const h = caseHue(c);
  const n1 = 3 + Math.floor(r() * 4), n2 = 3 + Math.floor(r() * 4);
  const rot1 = r() * Math.PI, rot2 = r() * Math.PI;
  const spokes = [0, 2, 3, 4, 6][Math.floor(r() * 5)];
  const orbit = r() > 0.5;
  const c1 = `hsl(${h} 95% 62%)`, c2 = `hsl(${(h + 45) % 360} 95% 68%)`;
  const gid = 'sg' + hashStr(key).toString(36);
  let sp = '';
  for (let i = 0; i < spokes; i++) {
    const a = rot1 + (i / spokes) * Math.PI * 2;
    sp += `<line x1="${(Math.cos(a) * 14).toFixed(1)}" y1="${(Math.sin(a) * 14).toFixed(1)}" x2="${(Math.cos(a) * 36).toFixed(1)}" y2="${(Math.sin(a) * 36).toFixed(1)}" stroke="${c2}" stroke-width="2.2" stroke-linecap="round" opacity=".75"/>`;
  }
  const svg = `<svg class="sigil ${cls}" width="${size}" height="${size}" viewBox="-50 -50 100 100" aria-hidden="true">
    <defs><radialGradient id="${gid}"><stop offset="0" stop-color="${c1}" stop-opacity=".55"/><stop offset="1" stop-color="${c1}" stop-opacity="0"/></radialGradient></defs>
    <polygon points="${polyPts(6, 46, Math.PI / 6)}" fill="hsl(${h} 70% 14% / .9)" stroke="${c1}" stroke-width="3.5"/>
    <circle r="34" fill="url(#${gid})"/>
    ${orbit ? `<circle r="38" fill="none" stroke="${c1}" stroke-width="1.2" stroke-dasharray="3 5" opacity=".7"/>` : ''}
    ${sp}
    <polygon points="${polyPts(n1, 28, rot1)}" fill="none" stroke="${c1}" stroke-width="3" stroke-linejoin="round"/>
    <polygon points="${polyPts(n2, 15, rot2)}" fill="${c2}" fill-opacity=".85" stroke="${c2}" stroke-width="1.5" stroke-linejoin="round"/>
    <circle r="4.5" fill="#fff"/>
  </svg>`;
  _sigilCache.set(key, svg);
  return svg;
}

// ---------------------------------------------------------------------------- countdown ring
/** Circular gauge: fraction of time used; number of days in the middle. */
function ringGauge(days, totalDays, color, size = 58, sub = '') {
  const R = 42, C = 2 * Math.PI * R;
  let frac = 0, txt = '—';
  if (days !== null && days !== undefined) {
    const total = Math.max(totalDays || 30, 1);
    frac = days < 0 ? 1 : Math.min(1, Math.max(0.03, 1 - days / total));
    txt = days < 0 ? `${-days}` : `${days}`;
  }
  const over = days !== null && days !== undefined && days < 0;
  return `<svg class="ring" width="${size}" height="${size}" viewBox="0 0 100 100">
    <circle cx="50" cy="50" r="${R}" fill="none" stroke="var(--ring-track)" stroke-width="8"/>
    <circle cx="50" cy="50" r="${R}" fill="none" stroke="${color}" stroke-width="8" stroke-linecap="round"
      stroke-dasharray="${(C * frac).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 50 50)" class="ring-arc ${over ? 'over' : ''}" style="filter:drop-shadow(0 0 4px ${color})"/>
    <text x="50" y="${sub ? 52 : 58}" text-anchor="middle" class="ring-num" fill="${over ? 'var(--bad)' : 'var(--text)'}">${txt}</text>
    ${sub ? `<text x="50" y="72" text-anchor="middle" class="ring-sub">${sub}</text>` : ''}
  </svg>`;
}

// ---------------------------------------------------------------------------- nearest deadline
function nearestDeadline(c) {
  const cand = [];
  const push = (iso, kind, label) => { const d = daysUntil(iso); if (d !== null) cand.push({ d, kind, label }); };
  push(c.dueDate, 'Due', 'Case due');
  push(c.authorityExpires, 'Legal', c.legalAuthority || 'Legal deadline');
  push(c.courtDate, 'Court', 'Court date');
  for (const t of openTasks(c)) push(t.due, 'Task', t.text);
  for (const d of c.devices || []) if (!DONE_DEV.includes(d.status)) push(d.due, 'Device', devName(d) + ' due');
  if (!cand.length) return null;
  // a legal deadline far in the past is usually satisfied; don't let it pin a case to "overdue" forever
  const relevant = cand.filter((x) => !(x.kind === 'Legal' && x.d < -2));
  const list = relevant.length ? relevant : cand;
  return list.sort((a, b) => a.d - b.d)[0];
}

// ---------------------------------------------------------------------------- count-up numbers
function countUp(root = document) {
  if (!Motion.on) return;
  root.querySelectorAll('[data-count]').forEach((el) => {
    const target = Number(el.dataset.count);
    if (!target) return;
    const t0 = performance.now(), dur = 900;
    const step = (t) => {
      const p = Math.min(1, (t - t0) / dur);
      el.textContent = Math.round(target * (1 - Math.pow(1 - p, 3)));
      if (p < 1) requestAnimationFrame(step);
    };
    el.textContent = '0';
    requestAnimationFrame(step);
  });
}

// ============================================================================ background network
const Plexus = {
  canvas: null, ctx: null, pts: [], raf: 0, last: 0,
  start() {
    this.canvas = document.getElementById('bgfx');
    if (!this.canvas) return;
    this.ctx = this.canvas.getContext('2d');
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.canvas.width = innerWidth * dpr; this.canvas.height = innerHeight * dpr;
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize(); addEventListener('resize', resize);
    const r = seeded(42);
    const n = Math.round(Math.min(70, (innerWidth * innerHeight) / 26000));
    this.pts = Array.from({ length: n }, () => ({ x: r() * innerWidth, y: r() * innerHeight, vx: (r() - 0.5) * 0.12, vy: (r() - 0.5) * 0.12 }));
    this.loop = this.loop.bind(this);
    this.raf = requestAnimationFrame(this.loop);
  },
  loop(t) {
    this.raf = requestAnimationFrame(this.loop);
    if (t - this.last < 40) return; // ~25fps is plenty for ambience
    this.last = t;
    const { ctx } = this, W = innerWidth, H = innerHeight;
    ctx.clearRect(0, 0, W, H);
    if (!Motion.on || document.hidden) { this.drawStatic(); return; }
    const light = document.documentElement.classList.contains('light');
    const col = light ? '74,108,247' : '90,170,255';
    for (const p of this.pts) {
      p.x += p.vx; p.y += p.vy;
      if (p.x < -20) p.x = W + 20; if (p.x > W + 20) p.x = -20;
      if (p.y < -20) p.y = H + 20; if (p.y > H + 20) p.y = -20;
    }
    ctx.lineWidth = 1;
    for (let i = 0; i < this.pts.length; i++) {
      const a = this.pts[i];
      for (let j = i + 1; j < this.pts.length; j++) {
        const b = this.pts[j], dx = a.x - b.x, dy = a.y - b.y, d2 = dx * dx + dy * dy;
        if (d2 < 170 * 170) {
          ctx.strokeStyle = `rgba(${col},${(1 - Math.sqrt(d2) / 170) * (light ? 0.10 : 0.13)})`;
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        }
      }
      ctx.fillStyle = `rgba(${col},${light ? 0.25 : 0.4})`;
      ctx.beginPath(); ctx.arc(a.x, a.y, 1.4, 0, 6.283); ctx.fill();
    }
  },
  drawStatic() {
    const { ctx } = this;
    const light = document.documentElement.classList.contains('light');
    ctx.fillStyle = light ? 'rgba(74,108,247,.18)' : 'rgba(90,170,255,.25)';
    for (const p of this.pts) { ctx.beginPath(); ctx.arc(p.x, p.y, 1.2, 0, 6.283); ctx.fill(); }
  },
};

// ============================================================================ CASE RADAR
/* Distance from centre = time until the case's nearest deadline (centre = overdue).
   Sector = exam stage. Colour = priority. Size = device count. Lines = shared agency / case agent. */
const RADAR_RINGS = [
  { d: -1, r: 0.2, label: 'OVERDUE' },
  { d: 0, r: 0.27, label: 'TODAY' },
  { d: 3, r: 0.39, label: '3 DAYS' },
  { d: 7, r: 0.53, label: '1 WEEK' },
  { d: 14, r: 0.7, label: '2 WEEKS' },
  { d: 30, r: 0.85, label: '30 DAYS' },
];
function radarRadius(days) {
  if (days === null) return 0.95;
  if (days < 0) return Math.max(0.09, 0.17 - Math.min(-days, 10) * 0.008);
  const K = RADAR_RINGS.slice(1);
  if (days >= 30) return Math.min(0.94, 0.85 + (days - 30) / 400);
  for (let i = 0; i < K.length - 1; i++) {
    if (days <= K[i + 1].d) return K[i].r + ((days - K[i].d) / (K[i + 1].d - K[i].d)) * (K[i + 1].r - K[i].r);
  }
  return 0.85;
}

const Radar = {
  raf: 0, nodes: [], prev: new Map(), hover: null, t0: 0, wrap: null,
  stop() { cancelAnimationFrame(this.raf); this.raf = 0; if (this.ro) this.ro.disconnect(); },
  mount(wrap, cases) {
    this.stop();
    this.wrap = wrap;
    const canvas = wrap.querySelector('canvas');
    const tip = wrap.querySelector('.radar-tip');
    const ctx = canvas.getContext('2d');
    this.ctx = ctx; this.canvas = canvas; this.tip = tip;
    const stages = S.meta.stages;
    const sectorW = (Math.PI * 2) / stages.length;
    const START = -Math.PI / 2;
    // place nodes
    const byStage = stages.map((s) => cases.filter((c) => c.stage === s.key).map((c) => ({ c, u: urgency(c) })).sort((a, b) => b.u.score - a.u.score));
    const ranked = cases.map((c) => ({ c, s: urgency(c).score })).sort((a, b) => b.s - a.s).slice(0, 6).map((x) => x.c.id);
    this.nodes = [];
    byStage.forEach((list, si) => {
      list.forEach(({ c, u }, i) => {
        const nd = nearestDeadline(c);
        const jitter = (seeded(hashStr(c.id))() - 0.5) * 0.25;
        const ang = START + sectorW * si + sectorW * (0.5 + (list.length > 1 ? ((i + 0.5) / list.length - 0.5) * 0.78 : 0) + jitter / list.length);
        const rr = radarRadius(nd ? nd.d : null) + (seeded(hashStr(c.id) + 7)() - 0.5) * 0.03;
        const p = this.prev.get(c.id);
        this.nodes.push({
          c, u, nd, ang, rr, size: 6 + Math.min((c.devices || []).length, 6) * 1.4,
          cur: p ? { ang: p.ang, rr: p.rr } : { ang: ang - 1.4, rr: 0 },
          label: ranked.includes(c.id), born: performance.now() + i * 60 + si * 40,
        });
      });
    });
    // links: shared agency or case agent
    this.links = [];
    for (let i = 0; i < this.nodes.length; i++) for (let j = i + 1; j < this.nodes.length; j++) {
      const a = this.nodes[i].c, b = this.nodes[j].c;
      if ((a.agency && a.agency === b.agency) || (a.caseAgent && a.caseAgent === b.caseAgent)) this.links.push([this.nodes[i], this.nodes[j], hashStr(a.id + b.id) % 1000 / 1000]);
    }
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = wrap.clientWidth, h = wrap.clientHeight;
      canvas.width = w * dpr; canvas.height = h * dpr; canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.W = w; this.H = h;
    };
    resize();
    this.ro = new ResizeObserver(resize); this.ro.observe(wrap);
    canvas.onmousemove = (e) => {
      const b = canvas.getBoundingClientRect();
      const x = e.clientX - b.left, y = e.clientY - b.top;
      let best = null, bd = 1e9;
      for (const n of this.nodes) { const dx = n.px - x, dy = n.py - y, d = dx * dx + dy * dy; if (d < bd && d < (n.size + 10) ** 2) { bd = d; best = n; } }
      this.hover = best;
      canvas.style.cursor = best ? 'pointer' : 'default';
      if (best) {
        const nd = best.nd;
        tip.innerHTML = `<div class="row" style="gap:10px">${sigil(best.c, 30)}<div><b>${caseLabel(best.c)}</b><div class="muted" style="font-size:11.5px">${caseSub(best.c)}</div></div></div>
          <div style="margin-top:8px;display:flex;gap:5px;flex-wrap:wrap">${prioPill(best.c.priority)}<span class="pill">${esc(stageLabel(best.c.stage))}</span>${nd ? `<span class="pill ${nd.d < 0 ? 'bad' : nd.d <= 3 ? 'warn' : ''}">${esc(nd.kind)} ${nd.d < 0 ? `${-nd.d}d overdue` : rel(nd.d)}</span>` : ''}</div>
          ${nextTask(best.c) ? `<div style="margin-top:8px;font-size:12.5px"><span class="muted">Next:</span> ${esc(nextTask(best.c).text)}</div>` : ''}`;
        tip.style.display = 'block';
        const tx = Math.min(best.px + 16, this.W - tip.offsetWidth - 8), ty = Math.max(8, Math.min(best.py - 20, this.H - tip.offsetHeight - 8));
        tip.style.left = tx + 'px'; tip.style.top = ty + 'px';
      } else tip.style.display = 'none';
    };
    canvas.onmouseleave = () => { this.hover = null; tip.style.display = 'none'; };
    canvas.onclick = () => { if (this.hover) location.hash = `#/case/${this.hover.c.id}/overview`; };
    this.t0 = performance.now();
    this.frame = this.frame.bind(this);
    this.raf = requestAnimationFrame(this.frame);
  },
  frame(t) {
    const motion = Motion.on;
    if (motion) this.raf = requestAnimationFrame(this.frame);
    const { ctx, W, H } = this;
    const light = document.documentElement.classList.contains('light');
    const cx = W / 2, cy = H / 2 + 4, R = Math.max(80, Math.min(W - 180, H - 70) / 2);
    const acc = cssVar('--accent'), text = cssVar('--text'), muted = cssVar('--muted');
    const grid = light ? 'rgba(60,80,140,' : 'rgba(110,170,255,';
    const PC = PRIO_COLOR();
    ctx.clearRect(0, 0, W, H);
    // backdrop
    const bg = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 1.05);
    bg.addColorStop(0, light ? 'rgba(74,108,247,.10)' : 'rgba(255,77,109,.16)');
    bg.addColorStop(0.18, light ? 'rgba(74,108,247,.05)' : 'rgba(80,140,255,.07)');
    bg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = bg; ctx.beginPath(); ctx.arc(cx, cy, R * 1.02, 0, 6.283); ctx.fill();
    // rings
    ctx.font = '600 9.5px ui-monospace, Menlo, Consolas, monospace';
    RADAR_RINGS.forEach((ring, i) => {
      ctx.strokeStyle = grid + (i === 0 ? '.55)' : '.20)');
      ctx.setLineDash(i === 0 ? [] : [2, 5]);
      ctx.lineWidth = i === 0 ? 1.5 : 1;
      if (i === 0) ctx.strokeStyle = 'rgba(255,92,122,.6)';
      ctx.beginPath(); ctx.arc(cx, cy, ring.r * R, 0, 6.283); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = i === 0 ? 'rgba(255,92,122,.85)' : grid + '.65)';
      ctx.fillText(ring.label, cx + 5, cy - ring.r * R - 4);
    });
    ctx.strokeStyle = grid + '.35)'; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, 6.283); ctx.stroke();
    // sectors + stage labels
    const stages = S.meta.stages, sw = 6.283 / stages.length, START = -Math.PI / 2;
    ctx.font = '700 10.5px ui-monospace, Menlo, Consolas, monospace';
    const stageBoxes = [];
    stages.forEach((s, i) => {
      const a = START + sw * i;
      ctx.strokeStyle = grid + '.16)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * R * 0.12, cy + Math.sin(a) * R * 0.12); ctx.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R); ctx.stroke();
      const am = a + sw / 2, lx = cx + Math.cos(am) * (R + 14), ly = cy + Math.sin(am) * (R + 14);
      const n = this.nodes.filter((x) => x.c.stage === s.key).length;
      ctx.textAlign = Math.abs(Math.cos(am)) < 0.2 ? 'center' : Math.cos(am) > 0 ? 'left' : 'right';
      const up = Math.sin(am) < -0.2 ? -12 : Math.sin(am) > 0.2 ? 4 : -4;
      ctx.font = '700 10.5px ui-monospace, Menlo, Consolas, monospace';
      ctx.fillStyle = n ? text : muted; ctx.fillText(s.label.toUpperCase(), lx, ly + up);
      { const w = ctx.measureText(s.label.toUpperCase()).width, al = ctx.textAlign;
        const x0 = al === 'center' ? lx - w / 2 : al === 'left' ? lx : lx - w;
        stageBoxes.push({ x0: x0 - 6, x1: x0 + w + 6, y0: ly + up - 14, y1: ly + up + 22 }); }
      ctx.font = '700 15px ui-monospace, Menlo, Consolas, monospace';
      ctx.fillStyle = n ? acc : muted; ctx.fillText(String(n), lx, ly + up + 17);
    });
    ctx.textAlign = 'left';
    // sweep
    const sweep = motion ? ((t - this.t0) * 0.00085) % 6.283 : 0;
    if (motion && ctx.createConicGradient) {
      const g = ctx.createConicGradient(sweep - 0.9 + START, cx, cy);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(0.143, light ? 'rgba(74,108,247,.16)' : 'rgba(76,201,255,.20)');
      g.addColorStop(0.1431, 'rgba(0,0,0,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, R, 0, 6.283); ctx.fill();
      ctx.strokeStyle = light ? 'rgba(74,108,247,.5)' : 'rgba(76,201,255,.55)'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(sweep + START) * R, cy + Math.sin(sweep + START) * R); ctx.stroke();
    }
    // positions (ease toward targets: nodes glide when cases change)
    const now = performance.now();
    for (const n of this.nodes) {
      const ready = now >= n.born;
      const k = motion ? (ready ? 0.075 : 0) : 1;
      n.cur.ang += (n.ang - n.cur.ang) * k;
      n.cur.rr += (n.rr - n.cur.rr) * k;
      n.px = cx + Math.cos(n.cur.ang) * n.cur.rr * R;
      n.py = cy + Math.sin(n.cur.ang) * n.cur.rr * R;
      this.prev.set(n.c.id, { ang: n.ang, rr: n.rr });
    }
    // links with travelling pulses
    for (const [a, b, off] of this.links) {
      ctx.strokeStyle = light ? 'rgba(90,110,180,.22)' : 'rgba(140,180,255,.16)'; ctx.lineWidth = 1;
      const mx = (a.px + b.px) / 2 + (cy - (a.py + b.py) / 2) * 0.15, my = (a.py + b.py) / 2 + ((a.px + b.px) / 2 - cx) * 0.15;
      ctx.beginPath(); ctx.moveTo(a.px, a.py); ctx.quadraticCurveTo(mx, my, b.px, b.py); ctx.stroke();
      if (motion) {
        const q = ((t * 0.00025) + off) % 1, iq = 1 - q;
        const px = iq * iq * a.px + 2 * iq * q * mx + q * q * b.px, py = iq * iq * a.py + 2 * iq * q * my + q * q * b.py;
        ctx.fillStyle = acc; ctx.shadowColor = acc; ctx.shadowBlur = 8;
        ctx.beginPath(); ctx.arc(px, py, 1.8, 0, 6.283); ctx.fill(); ctx.shadowBlur = 0;
      }
    }
    // nodes
    for (const n of this.nodes) {
      const col = PC[n.c.priority] || acc;
      let da = ((sweep + START) - n.cur.ang) % 6.283; if (da < 0) da += 6.283;
      const boost = motion ? Math.max(0, 1 - da / 1.1) : 0.3;
      const hov = this.hover === n;
      const overdue = n.nd && n.nd.d < 0;
      if (overdue && motion) {
        const ph = ((t * 0.0012) + hashStr(n.c.id) % 100 / 100) % 1;
        ctx.strokeStyle = `rgba(255,92,122,${(1 - ph) * 0.8})`; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(n.px, n.py, n.size + 4 + ph * 18, 0, 6.283); ctx.stroke();
      }
      if (n.c.pinned) {
        ctx.save(); ctx.translate(n.px, n.py); ctx.rotate(motion ? t * 0.0015 : 0);
        ctx.strokeStyle = acc; ctx.setLineDash([3, 4]); ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(0, 0, n.size + 7, 0, 6.283); ctx.stroke(); ctx.restore(); ctx.setLineDash([]);
      }
      ctx.globalAlpha = n.c.onHold ? 0.45 : 1;
      ctx.shadowColor = col; ctx.shadowBlur = 10 + boost * 22 + (hov ? 20 : 0);
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.arc(n.px, n.py, n.size * (hov ? 1.25 : 1), 0, 6.283); ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = `hsl(${caseHue(n.c)} 90% 85%)`;
      ctx.beginPath(); ctx.arc(n.px, n.py, Math.max(2, n.size * 0.38), 0, 6.283); ctx.fill();
      ctx.globalAlpha = 1;
    }
    // labels: pushed outward to the side the blip is on, stacked so they never overlap
    const labeled = this.nodes.filter((n) => n.label || this.hover === n);
    for (const side of [1, -1]) {
      const list = labeled.filter((n) => (n.px >= cx ? 1 : -1) === side).sort((a, b) => a.py - b.py);
      let lastY = -1e9;
      const placed = list.map((n) => {
        let y = Math.max(n.py, lastY + 19);
        // keep clear of the stage headings around the rim
        const lx = n.px + side * (n.size + 10), x0 = side > 0 ? lx - 4 : lx - 260, x1 = side > 0 ? lx + 260 : lx + 4;
        for (const b of stageBoxes) if (x1 > b.x0 && x0 < b.x1 && y + 9 > b.y0 && y - 9 < b.y1) y = b.y1 + 10;
        lastY = y; return { n, y };
      });
      // if the stack ran off the bottom, shift it up
      const over = placed.length ? placed[placed.length - 1].y - (H - 12) : 0;
      if (over > 0) placed.forEach((p) => { p.y -= over; });
      for (const { n, y } of placed) {
        const hov = this.hover === n;
        const no = leadNo(n.c), nm0 = caseName(n.c);
        const nm = nm0.length > 18 ? nm0.slice(0, 17) + '…' : nm0;
        const fNo = '700 11.5px ui-monospace, Menlo, Consolas, monospace', fNm = `${hov ? 600 : 500} 11px -apple-system, "Segoe UI", Inter, sans-serif`;
        ctx.font = fNo; const wNo = no ? ctx.measureText(no).width : 0;
        ctx.font = fNm; const wNm = nm ? ctx.measureText(nm).width : 0;
        const gap = no && nm ? 7 : 0, tw = wNo + gap + wNm;
        // put the label clear of the cluster: at least past the overdue core
        const minOff = Math.abs(n.px - cx) < R * 0.3 ? R * 0.3 - Math.abs(n.px - cx) : 0;
        const lx = n.px + side * (n.size + 10 + minOff);
        const col = PC[n.c.priority] || acc;
        if (Math.abs(y - n.py) > 2 || minOff) {
          ctx.strokeStyle = col; ctx.globalAlpha = 0.55; ctx.lineWidth = 1;
          ctx.beginPath(); ctx.moveTo(n.px + side * n.size, n.py); ctx.lineTo(lx - side * 4, y); ctx.stroke(); ctx.globalAlpha = 1;
        }
        ctx.fillStyle = light ? 'rgba(255,255,255,.9)' : 'rgba(8,11,20,.82)';
        const bx = side > 0 ? lx - 4 : lx - tw - 4;
        ctx.fillRect(bx, y - 9, tw + 8, 18);
        ctx.fillStyle = col; ctx.fillRect(side > 0 ? bx : bx + tw + 6, y - 9, 2, 18);
        const x0 = side > 0 ? lx : lx - tw;
        ctx.textAlign = 'left';
        if (no) { ctx.font = fNo; ctx.fillStyle = text; ctx.fillText(no, x0, y + 4); }
        if (nm) { ctx.font = fNm; ctx.fillStyle = muted; ctx.fillText(nm, x0 + wNo + gap, y + 4); }
      }
    }
  },
};

// ============================================================================ deadline runway
function runway(cases, opts = {}) {
  const PAST = 4, AHEAD = opts.ahead || 21, span = PAST + AHEAD + 1;
  const x = (d) => ((Math.max(-PAST, Math.min(AHEAD + 1, d)) + PAST) / span) * 100;
  const rows = cases.map((c) => ({ c, nd: nearestDeadline(c) }))
    .filter(({ nd }) => nd && nd.d <= AHEAD)
    .sort((a, b) => a.nd.d - b.nd.d || urgency(b.c).score - urgency(a.c).score)
    .slice(0, opts.limit || 9);
  const t0 = todayD();
  let ticks = '';
  for (let i = -PAST; i <= AHEAD; i++) {
    const d = new Date(t0); d.setDate(d.getDate() + i);
    const we = d.getDay() === 0 || d.getDay() === 6;
    ticks += `<div class="rw-day ${i === 0 ? 'today' : ''} ${we ? 'we' : ''} ${i < 0 ? 'past' : ''}" style="left:${x(i)}%;width:${100 / span}%">
      <span>${i === 0 ? 'TODAY' : d.toLocaleDateString(undefined, { weekday: 'narrow' })}</span><b>${d.getDate()}</b></div>`;
  }
  if (!rows.length) return `<div class="empty">No deadlines in the next ${AHEAD} days. 🎯</div>`;
  const lanes = rows.map(({ c, nd }) => {
    const col = PRIO_COLOR()[c.priority];
    const rec = daysUntil(c.receivedDate);
    const due = daysUntil(c.dueDate);
    const end = due !== null ? due : nd.d;
    const startD = rec !== null ? rec : end - 7;
    const prog = Math.max(0, stageIdx(c.stage)) / Math.max(1, S.meta.stages.length - 1);
    const over = end < 0;
    const marks = [];
    const mk = (iso, cls, title) => { const d = daysUntil(iso); if (d !== null && d >= -PAST && d <= AHEAD) marks.push(`<i class="rw-m ${cls}" style="left:${x(d) + 100 / span / 2}%" title="${esc(title)}"></i>`); };
    mk(c.dueDate, 'due', 'Case due ' + fmtDate(c.dueDate));
    mk(c.authorityExpires, 'legal', (c.legalAuthority || 'Legal') + ' deadline ' + fmtDate(c.authorityExpires));
    mk(c.courtDate, 'court', 'Court ' + fmtDate(c.courtDate));
    for (const t of openTasks(c)) mk(t.due, 'task', 'Task: ' + t.text + ' — ' + fmtDate(t.due));
    for (const d of c.devices || []) if (!DONE_DEV.includes(d.status)) mk(d.due, 'task', devName(d) + ' due — ' + fmtDate(d.due));
    const l = x(Math.min(startD, end)), r = x(end) + 100 / span;
    return `<div class="rw-lane" data-action="open-case" data-id="${c.id}">
      <div class="rw-name">${sigil(c, 22)}${caseLabel(c)}</div>
      <div class="rw-track">
        <div class="rw-bar ${over ? 'over' : ''}" style="left:${l}%;width:${Math.max(1.5, r - l)}%;--c:${col};--h:${caseHue(c)}">
          <div class="rw-prog" style="width:${prog * 100}%"></div></div>
        ${marks.join('')}
      </div>
      <div class="rw-when ${nd.d < 0 ? 'bad' : nd.d <= 2 ? 'warn' : ''}">${nd.d < 0 ? `${-nd.d}d over` : nd.d === 0 ? 'today' : `${nd.d}d`}<small>${esc(nd.kind)}</small></div>
    </div>`;
  }).join('');
  return `<div class="runway" style="--today:${x(0) + 100 / span / 2}%">
    <div class="rw-head"><div class="rw-name"></div><div class="rw-track">${ticks}</div><div class="rw-when"></div></div>
    <div class="rw-body">${lanes}</div>
    <div class="rw-legend"><span><i class="rw-m due"></i>Case due</span><span><i class="rw-m legal"></i>Legal deadline</span><span><i class="rw-m court"></i>Court</span><span><i class="rw-m task"></i>Task due</span><span><i class="lg-bar"></i>Received → due · fill = exam progress</span></div>
  </div>`;
}

// ============================================================================ evidence graph (devices around the case)
const DEV_COLORS = { received: '#8b95a8', acquiring: '#ffb347', acquired: '#6b8cff', processing: '#ffb347', analyzed: '#3ccf91', unable: '#ff5c7a', returned: '#3ccf91' };
function evidenceGraph(c, ro) {
  const devs = c.devices || [];
  const W = 760, H = devs.length > 6 ? 360 : 300, cx = W / 2, cy = H / 2;
  const R = Math.min(H / 2 - 50, 150), RX = Math.min(W / 2 - 120, 300);
  let links = '', nodes = '';
  devs.forEach((d, i) => {
    const a = -Math.PI / 2 + (i / Math.max(devs.length, 1)) * Math.PI * 2 + (devs.length === 2 ? Math.PI / 2 : 0);
    const x = cx + Math.cos(a) * RX, y = cy + Math.sin(a) * R;
    const col = DEV_COLORS[d.status] || '#8b95a8';
    const active = ['acquiring', 'processing'].includes(d.status);
    const done = ['analyzed', 'returned'].includes(d.status);
    links += `<line x1="${cx}" y1="${cy}" x2="${x}" y2="${y}" stroke="${col}" stroke-width="${active ? 2.2 : 1.4}" stroke-opacity="${done ? .8 : .55}" class="${active ? 'flow' : ''}" stroke-dasharray="${active ? '6 6' : done ? '' : '2 6'}"/>`;
    const right = x >= cx;
    nodes += `<g class="eg-node" data-action="edit-device" data-dev="${d.id}" transform="translate(${x},${y})">
      <circle r="26" fill="var(--panel)" stroke="${col}" stroke-width="2.5" style="filter:drop-shadow(0 0 ${active ? 10 : 5}px ${col})"/>
      ${active ? `<circle r="31" fill="none" stroke="${col}" stroke-width="1.2" stroke-dasharray="3 5" class="spin"/>` : ''}
      <g transform="translate(-11,-11) scale(.92)" stroke="${col}" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[deviceIcon(d.type)] || ''}</g>
      <text x="${right ? 36 : -36}" y="-3" text-anchor="${right ? 'start' : 'end'}" class="eg-t">${esc(d.item ? 'Item ' + d.item : d.type || 'Device')}</text>
      <text x="${right ? 36 : -36}" y="13" text-anchor="${right ? 'start' : 'end'}" class="eg-s" fill="${col}">${esc(devStatusLabel(d.status))}${d.makeModel ? ' · ' + esc(d.makeModel.slice(0, 22)) : ''}</text>
    </g>`;
  });
  return `<svg class="egraph" viewBox="0 0 ${W} ${H}" width="100%" style="max-height:${H}px">
    <circle cx="${cx}" cy="${cy}" r="58" fill="none" stroke="hsl(${caseHue(c)} 90% 60% / .25)" stroke-dasharray="2 6" class="spin-slow" style="transform-origin:${cx}px ${cy}px"/>
    ${links}
    <g transform="translate(${cx - 34},${cy - 34})">${sigil(c, 68).replace('<svg', '<svg x="0" y="0"')}</g>
    ${nodes}
    ${!devs.length ? `<text x="${cx}" y="${cy + 70}" text-anchor="middle" class="eg-s" fill="var(--muted)">No evidence items yet</text>` : ''}
  </svg>`;
}

// ============================================================================ 3D case sphere
// Same reading as the flat radar, in 3D: the closer a case sits to the glowing core the sooner it's due
// (inside the red core = overdue). Each wedge of longitude is an exam stage; colour = priority;
// size = number of devices. Drag to spin, buttons to zoom, hover a case anywhere on the dashboard
// and the globe turns to show it.
function radarTip(tip, c) {
  const nd = nearestDeadline(c);
  tip.innerHTML = `<div class="row" style="gap:10px">${sigil(c, 30)}<div><b>${caseLabel(c)}</b><div class="muted" style="font-size:11.5px">${caseSub(c)}</div></div></div>
    <div style="margin-top:8px;display:flex;gap:5px;flex-wrap:wrap">${prioPill(c.priority)}<span class="pill">${esc(stageLabel(c.stage))}</span>${nd ? `<span class="pill ${nd.d < 0 ? 'bad' : nd.d <= 3 ? 'warn' : ''}">${esc(nd.kind)} ${nd.d < 0 ? `${-nd.d}d overdue` : rel(nd.d)}</span>` : ''}</div>
    ${nextTask(c) ? `<div style="margin-top:8px;font-size:12.5px"><span class="muted">Next:</span> ${esc(nextTask(c).text)}</div>` : ''}`;
}

// urgency = latitude: the higher on the globe, the sooner it's due; the red polar cap is overdue
const DEG = Math.PI / 180;
const SPHERE_BANDS = [
  { d: 0, lat: 42, label: 'TODAY' },
  { d: 3, lat: 26, label: '3 DAYS' },
  { d: 7, lat: 10, label: '1 WEEK' },
  { d: 14, lat: -8, label: '2 WEEKS' },
  { d: 30, lat: -28, label: '30 DAYS' },
];
const OVERDUE_LAT = 52;
function sphereLat(days) {
  if (days === null) return -56 * DEG;
  if (days < 0) return (60 + Math.min(-days, 10) * 1.3) * DEG;
  if (days >= 30) return (-28 - Math.min((days - 30) / 60, 1) * 14) * DEG;
  const K = SPHERE_BANDS;
  for (let i = 0; i < K.length - 1; i++) if (days <= K[i + 1].d) return (K[i].lat + ((days - K[i].d) / (K[i + 1].d - K[i].d)) * (K[i + 1].lat - K[i].lat)) * DEG;
  return -28 * DEG;
}
const BEAM = { critical: 0.34, high: 0.25, medium: 0.17, low: 0.11 };

// soft round glow sprites, cached per colour (drawImage is far cheaper than a gradient per star)
const _sprites = new Map();
function glowSprite(rgb, hard = 0.0) {
  const k = rgb + '|' + hard;
  if (_sprites.has(k)) return _sprites.get(k);
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d'), gr = g.createRadialGradient(32, 32, 0, 32, 32, 30);
  gr.addColorStop(0, `rgba(${rgb},1)`); gr.addColorStop(Math.max(0.05, hard), `rgba(${rgb},${hard ? 0.9 : 0.55})`);
  gr.addColorStop(0.45, `rgba(${rgb},.18)`); gr.addColorStop(1, `rgba(${rgb},0)`);
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  _sprites.set(k, c); return c;
}
const hexRgb = (h) => { h = (h || '#4cc9ff').trim().replace('#', ''); if (h.length === 3) h = h.split('').map((x) => x + x).join(''); const n = parseInt(h, 16); return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`; };
const gauss = (r) => { let u = 0, v = 0; while (!u) u = r(); while (!v) v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(6.283 * v); };

// ============================================================================ 3D case galaxy
// A globe made of stars with a spiral galaxy turning inside it. Same reading as before: the higher a
// case-star sits, the sooner it's due (red cap = overdue); longitude wedge = stage; spikes = priority.
// Drag to orbit, wheel to fly in/out, click a case to fly to it and open its holo-panel.
const SPACE = { text: '#e8eefc', muted: '#8a97b5', acc: '#4cc9ff' };
const Sphere = {
  raf: 0, nodes: [], prev: new Map(), hover: null, focusId: null, selId: null,
  yaw: 0.5, pitch: 0.5, dist: 3.4, cxOff: 0, spin: true, vYaw: 0, vPitch: 0, target: null, last: 0,
  HOME: { pitch: 0.5, dist: 3.4 },
  stop() {
    cancelAnimationFrame(this.raf); this.raf = 0;
    if (this.ro) this.ro.disconnect(); this.ro = null;
    this.prev = new Map(this.nodes.map((n) => [n.c.id, n.cur]));
  },
  build() {
    if (this.stars) return;
    const r = seeded(4242);
    // globe shell: fibonacci sphere with jitter
    const N = 1300; this.shell = [];
    for (let i = 0; i < N; i++) {
      const y = 1 - (2 * (i + 0.5)) / N, rad = Math.sqrt(1 - y * y), th = i * 2.39996 + r() * 0.05;
      const rr = 1 + gauss(r) * 0.012;
      this.shell.push({ x: Math.cos(th) * rad * rr, y: y * rr, z: Math.sin(th) * rad * rr, b: 0.25 + r() * 0.75, tw: r() * 6.28, c: r() < 0.15 ? '255,214,170' : r() < 0.5 ? '170,205,255' : '220,232,255' });
    }
    // spiral galaxy in the equatorial plane
    const arms = 3, G = 2800; this.disk = [];
    for (let i = 0; i < G; i++) {
      const arm = i % arms, d = Math.pow(r(), 1.5) * 0.86 + 0.02;
      const spread = gauss(r) * (0.2 * (1 - d) + 0.07);
      const ang = (arm * 6.283) / arms + d * 5.6 + spread;
      const hot = d < 0.18;
      const col = hot ? (r() < 0.5 ? '255,226,190' : '255,244,225') : r() < 0.4 ? '125,175,255' : r() < 0.7 ? '178,128,255' : r() < 0.85 ? '255,140,210' : '200,225,255';
      this.disk.push({ d, ang, y: gauss(r) * 0.035 * (1 - d * 0.6), s: 0.6 + r() * (hot ? 1.6 : 1.2), a: 0.35 + r() * 0.65, col });
    }
    // nebula clouds
    const neb = ['139,92,246', '76,201,255', '236,72,153', '59,130,246', '45,212,191'];
    this.clouds = [];
    for (let i = 0; i < 18; i++) {
      const la = (r() - 0.5) * 2.2, lo = r() * 6.283, rr = 0.35 + r() * 0.6;
      this.clouds.push({ x: rr * Math.cos(la) * Math.sin(lo), y: rr * Math.sin(la) * 0.7, z: rr * Math.cos(la) * Math.cos(lo), sz: 0.35 + r() * 0.45, a: 0.08 + r() * 0.08, col: neb[i % neb.length] });
    }
    // overdue cap: red nebula at the north pole
    for (let i = 0; i < 7; i++) {
      const la = (62 + r() * 24) * DEG, lo = r() * 6.283;
      this.clouds.push({ x: 0.95 * Math.cos(la) * Math.sin(lo), y: 0.95 * Math.sin(la), z: 0.95 * Math.cos(la) * Math.cos(lo), sz: 0.3 + r() * 0.25, a: 0.16, col: '255,70,105', red: true });
    }
    // distant background stars (directions)
    this.stars = [];
    for (let i = 0; i < 520; i++) {
      const y = r() * 2 - 1, th = r() * 6.283, rad = Math.sqrt(1 - y * y);
      this.stars.push({ x: rad * Math.cos(th), y, z: rad * Math.sin(th), b: 0.2 + r() * 0.8, s: r() < 0.06 ? 1.8 : 1 });
    }
  },
  mount(wrap, cases) {
    this.stop(); this.build();
    this.wrap = wrap;
    const canvas = wrap.querySelector('canvas'), tip = wrap.querySelector('.radar-tip');
    this.canvas = canvas; this.ctx = canvas.getContext('2d'); this.tip = tip;
    this.hover = null; this.focusId = null;
    const stages = S.meta.stages, sw = (Math.PI * 2) / stages.length;
    this.sw = sw;
    const ranked = cases.map((c) => ({ c, s: urgency(c).score })).sort((a, b) => b.s - a.s).slice(0, 7).map((x) => x.c.id);
    this.nodes = [];
    stages.forEach((st, si) => {
      const list = cases.filter((c) => c.stage === st.key).sort((a, b) => urgency(b).score - urgency(a).score);
      list.forEach((c, i) => {
        const rnd = seeded(hashStr(c.id));
        const nd = nearestDeadline(c);
        const k = list.length > 1 ? i / (list.length - 1) : 0.5;
        const lon = sw * si + sw * (0.18 + 0.64 * k) + (rnd() - 0.5) * sw * 0.08;
        const lat = sphereLat(nd ? nd.d : null) + (rnd() - 0.5) * 4 * DEG;
        const p = this.prev.get(c.id);
        this.nodes.push({
          c, nd, lon, lat, rr: 1.02, size: 4.2 + Math.min((c.devices || []).length, 6) * 1.1, beam: BEAM[c.priority] || 0.15,
          rgb: hexRgb(PRIO_COLOR()[c.priority]),
          cur: p ? { ...p } : { lon: lon - 1.6, lat: lat * 0.3, rr: 1.02 },
          label: ranked.includes(c.id),
        });
      });
    });
    this.links = [];
    for (let i = 0; i < this.nodes.length; i++) for (let j = i + 1; j < this.nodes.length; j++) {
      const a = this.nodes[i].c, b = this.nodes[j].c;
      if ((a.agency && a.agency === b.agency) || (a.caseAgent && a.caseAgent === b.caseAgent)) this.links.push([this.nodes[i], this.nodes[j], (hashStr(a.id + b.id) % 1000) / 1000]);
    }
    if (this.selId && !this.nodes.some((n) => n.c.id === this.selId)) this.selId = null;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = wrap.clientWidth, h = wrap.clientHeight;
      canvas.width = w * dpr; canvas.height = h * dpr; canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.W = w; this.H = h; this.kick();
    };
    resize();
    this.ro = new ResizeObserver(resize); this.ro.observe(wrap);

    // ---- interaction
    let drag = null;
    canvas.onpointerdown = (e) => { drag = { x: e.clientX, y: e.clientY, moved: 0 }; canvas.setPointerCapture(e.pointerId); if (!this.selId) this.target = null; };
    canvas.onpointermove = (e) => {
      const b = canvas.getBoundingClientRect();
      const x = e.clientX - b.left, y = e.clientY - b.top;
      if (drag) {
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        drag.x = e.clientX; drag.y = e.clientY; drag.moved += Math.abs(dx) + Math.abs(dy);
        if (drag.moved > 4) {
          const k = 0.0055 * Math.min(1, this.dist / 3);
          this.yaw += dx * k; this.pitch = Math.max(-1.35, Math.min(1.35, this.pitch + dy * k));
          this.vYaw = dx * k; this.vPitch = dy * k; this.target = null;
          this.hover = null; tip.style.display = 'none'; canvas.style.cursor = 'grabbing';
        }
        return this.kick();
      }
      let best = null, bz = -1e9;
      for (const n of this.nodes) {
        if (n.px === undefined || n.hidden) continue;
        const dx = n.px - x, dy = n.py - y, rad = n.pr + 8;
        if (dx * dx + dy * dy < rad * rad && n.pz > bz) { bz = n.pz; best = n; }
      }
      if (best !== this.hover) this.kick();
      this.hover = best;
      canvas.style.cursor = best ? 'pointer' : 'grab';
      if (best && best.c.id !== this.selId) {
        radarTip(tip, best.c);
        tip.style.display = 'block';
        tip.style.left = Math.min(best.px + 16, this.W - tip.offsetWidth - 8) + 'px';
        tip.style.top = Math.max(8, Math.min(best.py - 20, this.H - tip.offsetHeight - 8)) + 'px';
      } else tip.style.display = 'none';
    };
    canvas.onpointerup = () => {
      const click = drag && drag.moved < 5;
      drag = null; canvas.style.cursor = this.hover ? 'pointer' : 'grab';
      if (click && this.hover) this.select(this.hover.c.id);
      else if (click && this.selId) this.back();
    };
    canvas.onpointerleave = () => { if (!drag) { this.hover = null; tip.style.display = 'none'; this.kick(); } };
    canvas.ondblclick = () => this.reset();
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.dist = Math.max(0.35, Math.min(7, this.dist * Math.exp(e.deltaY * 0.0012)));
      if (this.target) delete this.target.dist;
      this.kick();
    }, { passive: false });
    wrap.onclick = (e) => {
      const b = e.target.closest('[data-sph]'); if (!b) return;
      const a = b.dataset.sph;
      if (a === 'in') this.flyDist(this.dist / 1.35);
      if (a === 'out') this.flyDist(this.dist * 1.35);
      if (a === 'reset') this.reset();
      if (a === 'back') this.back();
      if (a === 'full') this.fullscreen();
      if (a === 'spin') { this.spin = !this.spin; b.classList.toggle('on', this.spin); }
      this.kick();
    };
    const sb = wrap.querySelector('[data-sph="spin"]'); if (sb) sb.classList.toggle('on', this.spin);
    if (!this._keys) {
      this._keys = true;
      document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || !this.ctx || !document.body.contains(this.canvas)) return;
        if (this.selId) this.back(); else if (document.querySelector('.radar-card.sph-full')) this.fullscreen(false);
      });
    }
    if (this.selId) this.showPanel(this.nodes.find((n) => n.c.id === this.selId).c, true);
    this.frame = this.frame.bind(this);
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  },
  flyDist(d) { this.target = { ...(this.target || {}), dist: Math.max(0.35, Math.min(7, d)) }; this.kick(); },
  reset() { this.selId = null; this.hidePanel(); this.target = { yaw: this.yaw, pitch: this.HOME.pitch, dist: this.HOME.dist, cxOff: 0 }; this.vYaw = this.vPitch = 0; this.kick(); },
  fullscreen(on) {
    const card = this.wrap && this.wrap.closest('.radar-card'); if (!card) return;
    on = on === undefined ? !card.classList.contains('sph-full') : on;
    card.classList.toggle('sph-full', on);
    document.body.classList.toggle('sph-lock', on);
    const b = this.wrap.querySelector('[data-sph="full"]'); if (b) b.classList.toggle('on', on);
  },
  // fly the camera to a case star and open its panel
  select(id) {
    const n = this.nodes.find((x) => x.c.id === id); if (!n) return;
    this.selId = id; this.hover = null; this.tip.style.display = 'none';
    const d = Math.atan2(Math.sin(-n.lon - this.yaw), Math.cos(-n.lon - this.yaw));
    // park the star in the middle of the open space left of the panel
    const panelW = Math.min(400, this.W * 0.46) + 56, wide = this.W > 560;
    this.target = { yaw: this.yaw + d, pitch: Math.max(-1.3, Math.min(1.3, n.lat)), dist: 1.62, cxOff: wide ? (this.W - panelW) / 2 - this.W / 2 : 0 };
    this.vYaw = this.vPitch = 0;
    this.showPanel(n.c);
    this.kick();
  },
  back() { this.selId = null; this.hidePanel(); this.target = { yaw: this.yaw + 0.35, pitch: this.HOME.pitch, dist: this.HOME.dist, cxOff: 0 }; this.kick(); },
  showPanel(c, instant) {
    const el = this.wrap.querySelector('.sph-detail'); if (!el) return;
    el.innerHTML = sphereDetail(c);
    el.classList.remove('show'); if (instant) el.classList.add('show'); else { void el.offsetWidth; setTimeout(() => el.classList.add('show'), 350); }
  },
  hidePanel() { const el = this.wrap && this.wrap.querySelector('.sph-detail'); if (el) el.classList.remove('show'); },
  // turn the globe so a case faces you (hovering a case elsewhere on the dashboard)
  focus(id) {
    if (this.focusId === id || this.selId) return;
    this.focusId = id;
    const n = id && this.nodes.find((x) => x.c.id === id);
    if (n) {
      const d = Math.atan2(Math.sin(-n.lon - this.yaw), Math.cos(-n.lon - this.yaw));
      this.target = { yaw: this.yaw + d, pitch: Math.max(0.25, Math.min(0.8, 0.35 + n.lat * 0.35)) };
    } else this.target = null;
    this.kick();
  },
  kick() { if (!Motion.on && this.ctx && !this.raf) this.raf = requestAnimationFrame(this.frame); },
  frame(t) {
    const motion = Motion.on;
    this.raf = 0;
    const dt = Math.min(50, t - this.last), dtE = Math.min(160, t - this.last); this.last = t;
    let busy = false;
    if (this.target) {
      const T = this.target, e = motion ? 1 - Math.exp(-dtE / 170) : 1;
      let done = true;
      for (const k of ['yaw', 'pitch', 'dist', 'cxOff']) {
        if (T[k] === undefined) continue;
        const dv = T[k] - this[k]; this[k] += dv * e;
        if (Math.abs(dv) > (k === 'cxOff' ? 0.5 : 0.002)) done = false;
      }
      this.vYaw = this.vPitch = 0;
      if (done) this.target = null; busy = true;
    } else {
      if (Math.abs(this.vYaw) > 0.0004) { this.yaw += this.vYaw; this.vYaw *= 0.93; busy = true; }
      if (Math.abs(this.vPitch) > 0.0004) { this.pitch = Math.max(-1.35, Math.min(1.35, this.pitch + this.vPitch)); this.vPitch *= 0.9; busy = true; }
      if (motion && this.spin && !this.hover && !this.focusId && !this.selId) this.yaw += dt * 0.00012;
    }
    const en = motion ? 1 - Math.exp(-dt / 220) : 1;
    for (const n of this.nodes) { n.cur.lon += (n.lon - n.cur.lon) * en; n.cur.lat += (n.lat - n.cur.lat) * en; }
    this.draw(motion ? t : 0);
    if (motion || busy) this.raf = requestAnimationFrame(this.frame);
  },
  draw(t) {
    const { ctx, W, H } = this;
    const { text, muted, acc } = SPACE;
    const K = Math.max(70, Math.min(W - 230, H - 80) / 2), F = 3.4, dist = this.dist;
    const cx = W / 2 + this.cxOff, cy = H / 2 + 6;
    const cyw = Math.cos(this.yaw), syw = Math.sin(this.yaw), cp = Math.cos(this.pitch), spt = Math.sin(this.pitch);
    const rot = (x, y, z) => { const x1 = x * cyw + z * syw, z1 = -x * syw + z * cyw; return [x1, y * cp - z1 * spt, y * spt + z1 * cp]; };
    // world (unit sphere = globe) -> screen; null if behind the camera
    const P = (x, y, z) => {
      const [x1, y1, z2] = rot(x, y, z), dz = dist - z2;
      if (dz < 0.06) return null;
      const s = (K * F) / dz;
      return [cx + x1 * s, cy - y1 * s, z2, s / K];
    };
    const PS = (r, la, lo) => P(r * Math.cos(la) * Math.sin(lo), r * Math.sin(la), r * Math.cos(la) * Math.cos(lo));
    const tt = t * 0.001;
    ctx.clearRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'source-over';

    // deep space backdrop
    const bg = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(W, H) * 0.75);
    bg.addColorStop(0, '#120f2e'); bg.addColorStop(0.45, '#0a0b1d'); bg.addColorStop(1, '#04050c');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
    // distant stars (gnomonic projection of directions behind the scene)
    for (const st of this.stars) {
      const [x1, y1, z2] = rot(st.x, st.y, st.z);
      if (z2 > -0.12) continue;
      const sx = cx - this.cxOff * 0.6 + (x1 / -z2) * K * 1.25, sy = cy - (y1 / -z2) * K * 1.25;
      if (sx < 0 || sy < 0 || sx > W || sy > H) continue;
      const tw = t ? 0.6 + 0.4 * Math.sin(tt * 1.5 + st.b * 40) : 0.8;
      ctx.fillStyle = `rgba(210,220,255,${(st.b * tw * 0.7).toFixed(3)})`;
      ctx.fillRect(sx, sy, st.s, st.s);
    }

    ctx.globalCompositeOperation = 'lighter';
    // nebula clouds
    const pulse = t ? 0.5 + 0.5 * Math.sin(t * 0.0035) : 0.6;
    for (const cl of this.clouds) {
      const p = P(cl.x, cl.y, cl.z); if (!p) continue;
      const r = cl.sz * K * p[3] * 1.6;
      if (r > W * 3) continue;
      const a = Math.min(0.5, cl.a * (cl.red ? 0.75 + pulse * 0.6 : 1) * (p[2] > 0 ? 1 : 0.7));
      const g = ctx.createRadialGradient(p[0], p[1], 0, p[0], p[1], r);
      g.addColorStop(0, `rgba(${cl.col},${(a * 0.9).toFixed(3)})`); g.addColorStop(0.4, `rgba(${cl.col},${(a * 0.35).toFixed(3)})`); g.addColorStop(1, `rgba(${cl.col},0)`);
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(p[0], p[1], r, 0, 6.283); ctx.fill();
    }
    // galactic core
    const o = P(0, 0, 0);
    if (o) {
      const r = K * o[3] * 0.55;
      ctx.globalAlpha = 0.55; ctx.drawImage(glowSprite('255,214,170'), o[0] - r, o[1] - r, r * 2, r * 2);
      ctx.globalAlpha = 0.9; ctx.drawImage(glowSprite('255,245,230', 0.12), o[0] - r * 0.22, o[1] - r * 0.22, r * 0.44, r * 0.44);
    }
    // spiral disk (differential rotation: inner stars orbit faster)
    for (const s of this.disk) {
      const a = s.ang + (t ? tt * 0.05 / (0.25 + s.d) : 0);
      const p = P(Math.cos(a) * s.d, s.y, Math.sin(a) * s.d); if (!p) continue;
      const sz = s.s * Math.min(6, p[3]);
      ctx.globalAlpha = s.a * 0.85;
      if (sz > 2.2) { const q = sz * 2.2; ctx.drawImage(glowSprite(s.col, 0.2), p[0] - q / 2, p[1] - q / 2, q, q); }
      else { ctx.fillStyle = `rgb(${s.col})`; ctx.fillRect(p[0] - sz / 2, p[1] - sz / 2, sz, sz); }
    }
    // the globe: shell of stars, brighter on the near side
    for (const s of this.shell) {
      const p = P(s.x, s.y, s.z); if (!p) continue;
      const front = p[2] > 0;
      const tw = t ? 0.65 + 0.35 * Math.sin(tt * 1.8 + s.tw) : 0.8;
      ctx.globalAlpha = s.b * tw * (front ? 0.85 : 0.28);
      ctx.fillStyle = `rgb(${s.c})`;
      const sz = Math.min(7, 1.25 * p[3]);
      if (sz > 2.2) { const q = sz * 2.2; ctx.drawImage(glowSprite(s.c, 0.2), p[0] - q / 2, p[1] - q / 2, q, q); }
      else ctx.fillRect(p[0] - sz / 2, p[1] - sz / 2, sz, sz);
    }
    ctx.globalAlpha = 1;

    // urgency bands as dotted star-rings, overdue ring in red
    const ring = (latD, col, n, al, alB) => {
      const la = latD * DEG;
      for (let j = 0; j < n; j++) {
        const p = PS(1.0, la, (6.283 * j) / n + (t ? tt * 0.02 : 0)); if (!p) continue;
        ctx.globalAlpha = p[2] > 0 ? al : alB; ctx.fillStyle = col;
        const sz = Math.min(3, 1.4 * p[3]); ctx.fillRect(p[0] - sz / 2, p[1] - sz / 2, sz, sz);
      }
    };
    ring(OVERDUE_LAT, 'rgb(255,92,122)', 110, 0.55 + pulse * 0.4, 0.18);
    SPHERE_BANDS.forEach((b) => ring(b.lat, 'rgb(110,200,255)', 120, 0.5, 0.1));
    // stage boundary meridians
    S.meta.stages.forEach((st, si) => {
      for (let k = 0; k <= 40; k++) {
        const p = PS(1.0, -1.35 + (2.7 * k) / 40, this.sw * si); if (!p) continue;
        ctx.globalAlpha = p[2] > 0 ? 0.42 : 0.1; ctx.fillStyle = 'rgb(160,190,255)';
        ctx.fillRect(p[0] - 0.8, p[1] - 0.8, 1.6, 1.6);
      }
    });
    ctx.globalAlpha = 1;

    // links between related cases (shared agency/agent)
    for (const n of this.nodes) { const p = PS(n.cur.rr, n.cur.lat, n.cur.lon); n.hidden = !p; if (p) { n.px = p[0]; n.py = p[1]; n.pz = p[2]; n.ps = p[3]; n.pr = Math.min(60, n.size * p[3]); } }
    for (const [a, b, ph] of this.links) {
      if (a.hidden || b.hidden) continue;
      const pts = [];
      for (let k = 0; k <= 18; k++) {
        const s = k / 18;
        const lo = a.cur.lon + Math.atan2(Math.sin(b.cur.lon - a.cur.lon), Math.cos(b.cur.lon - a.cur.lon)) * s;
        const la = a.cur.lat + (b.cur.lat - a.cur.lat) * s, r = 1.02 * (1 + 0.2 * Math.sin(Math.PI * s));
        const p = PS(r, la, lo); if (p) pts.push(p);
      }
      if (pts.length < 2) continue;
      ctx.strokeStyle = `rgba(170,130,255,${((a.pz + b.pz) / 2 > 0 ? 0.4 : 0.15).toFixed(2)})`; ctx.lineWidth = 1;
      ctx.beginPath(); pts.forEach((p, k) => (k ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.stroke();
      if (t) { const q = pts[Math.floor((((t * 0.00035 + ph) % 1) + 1) % 1 * (pts.length - 1))]; ctx.globalAlpha = 0.9; ctx.drawImage(glowSprite('200,170,255'), q[0] - 5, q[1] - 5, 10, 10); ctx.globalAlpha = 1; }
    }

    // stage labels + band labels (hidden once you fly in close)
    const far = dist > 2.3;
    const stageLbl = S.meta.stages.map((st, si) => ({ st, p: PS(1.22, -40 * DEG, this.sw * (si + 0.5)), n: this.nodes.filter((x) => x.c.stage === st.key).length }));
    ctx.globalCompositeOperation = 'source-over';
    const boxes = [];
    if (far) {
      ctx.textAlign = 'center';
      for (const L of stageLbl) {
        if (!L.p) continue;
        const a = L.p[2] > 0.15 ? 1 : (L.p[2] + 0.45) / 0.6; if (a <= 0.02) continue;
        ctx.globalAlpha = Math.min(1, a);
        ctx.font = '700 10.5px ui-monospace, Menlo, Consolas, monospace'; ctx.fillStyle = L.n ? text : muted; ctx.fillText(L.st.label.toUpperCase(), L.p[0], L.p[1] - 4);
        ctx.font = '700 14px ui-monospace, Menlo, Consolas, monospace'; ctx.fillStyle = L.n ? acc : muted; ctx.fillText(String(L.n), L.p[0], L.p[1] + 12);
        boxes.push({ x0: L.p[0] - 50, x1: L.p[0] + 50, y0: L.p[1] - 16, y1: L.p[1] + 16 });
      }
      ctx.globalAlpha = 1;
      ctx.font = '600 9.5px ui-monospace, Menlo, Consolas, monospace'; ctx.textAlign = 'right';
      const leftLon = -this.yaw - Math.PI / 2;
      [{ lat: OVERDUE_LAT + 6, label: 'OVERDUE', red: true }, ...SPHERE_BANDS].forEach((b) => {
        const q = PS(1.04, b.lat * DEG, leftLon); if (!q) return;
        ctx.fillStyle = b.red ? 'rgba(255,120,145,.95)' : 'rgba(140,200,255,.8)';
        ctx.fillText(b.label, q[0] - 6, q[1] + 3);
        boxes.push({ x0: q[0] - 70, x1: q[0] - 2, y0: q[1] - 8, y1: q[1] + 6 });
      });
    }

    // case stars, back to front
    ctx.globalCompositeOperation = 'lighter';
    const order = this.nodes.filter((n) => !n.hidden).sort((a, b) => a.pz - b.pz);
    for (const n of order) {
      const front = n.pz > 0, hov = this.hover === n || this.focusId === n.c.id, sel = this.selId === n.c.id;
      const fade = front ? 1 : Math.max(0.15, 0.35 + 0.5 * n.pz);
      const r = n.pr * (hov ? 1.3 : 1);
      // halo
      ctx.globalAlpha = fade * 0.9; ctx.drawImage(glowSprite(n.rgb), n.px - r * 3.2, n.py - r * 3.2, r * 6.4, r * 6.4);
      // diffraction spikes: longer = higher priority
      const L = r * (2.2 + n.beam * 10) * (hov || sel ? 1.25 : 1), tw = t ? 0.85 + 0.15 * Math.sin(tt * 3 + n.lon * 7) : 1;
      ctx.globalAlpha = fade * 0.75 * tw;
      for (const [dx, dy] of [[1, 0], [0, 1]]) {
        const g = ctx.createLinearGradient(n.px - dx * L, n.py - dy * L, n.px + dx * L, n.py + dy * L);
        g.addColorStop(0, `rgba(${n.rgb},0)`); g.addColorStop(0.5, `rgba(255,255,255,.95)`); g.addColorStop(1, `rgba(${n.rgb},0)`);
        ctx.strokeStyle = g; ctx.lineWidth = Math.max(1, r * 0.18);
        ctx.beginPath(); ctx.moveTo(n.px - dx * L, n.py - dy * L); ctx.lineTo(n.px + dx * L, n.py + dy * L); ctx.stroke();
      }
      // core
      ctx.globalAlpha = fade; ctx.drawImage(glowSprite('255,255,255', 0.25), n.px - r * 0.9, n.py - r * 0.9, r * 1.8, r * 1.8);
      const overdue = n.nd && n.nd.d < 0;
      if (overdue && t) {
        const k = (t * 0.0012 + (hashStr(n.c.id) % 100) / 100) % 1;
        ctx.globalAlpha = fade * (1 - k) * 0.8; ctx.strokeStyle = `rgb(${n.rgb})`; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(n.px, n.py, r + k * 22, 0, 6.283); ctx.stroke();
      }
      if (sel) {
        // targeting reticle
        ctx.globalAlpha = 1; ctx.strokeStyle = acc; ctx.lineWidth = 1.5;
        const rr = r * 2.6 + 10, a0 = t ? tt * 0.8 : 0;
        for (let q = 0; q < 4; q++) { ctx.beginPath(); ctx.arc(n.px, n.py, rr, a0 + q * 1.5708, a0 + q * 1.5708 + 0.7); ctx.stroke(); }
        ctx.globalAlpha = 0.5; ctx.beginPath(); ctx.arc(n.px, n.py, rr + 8, -a0 * 1.3, -a0 * 1.3 + 4.5); ctx.stroke();
      } else if (hov) { ctx.globalAlpha = 1; ctx.strokeStyle = text; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.arc(n.px, n.py, r * 1.6 + 6, 0, 6.283); ctx.stroke(); }
      ctx.globalAlpha = 1;
    }
    ctx.globalCompositeOperation = 'source-over';

    // labels: most urgent near-side cases, whatever you point at, and the selected one
    const want = [...order].reverse().filter((n) => (this.selId ? n.c.id === this.selId || this.hover === n : this.hover === n || this.focusId === n.c.id || (n.label && n.pz > -0.08)));
    const fNo = '700 11.5px ui-monospace, Menlo, Consolas, monospace', fNm = '500 11px -apple-system, "Segoe UI", Inter, sans-serif';
    for (const n of want) {
      if (this.selId === n.c.id && this.dist < 2.2) continue; // the panel shows it
      const hov = this.hover === n || this.focusId === n.c.id;
      const no = leadNo(n.c), nm0 = caseName(n.c), nm = nm0.length > 18 ? nm0.slice(0, 17) + '…' : nm0;
      ctx.font = fNo; const wNo = no ? ctx.measureText(no).width : 0;
      ctx.font = fNm; const wNm = nm ? ctx.measureText(nm).width : 0;
      const gap = no && nm ? 7 : 0, tw = wNo + gap + wNm;
      const pref = n.px >= cx ? 1 : -1, ax = n.px, ay = n.py - n.pr * 0.2;
      let placed = null, side = pref;
      for (const [sd, dy] of [[pref, -14], [pref, 14], [-pref, -14], [-pref, 14], [pref, -36], [pref, 36], [-pref, 36]]) {
        side = sd;
        const lx = ax + side * (n.pr * 1.4 + 14), y = ay + dy;
        const bx = side > 0 ? lx - 4 : lx - tw - 4;
        const box = { x0: bx, x1: bx + tw + 8, y0: y - 10, y1: y + 10 };
        if (box.x0 < 2 || box.x1 > W - 2) continue;
        if (!boxes.some((b) => box.x1 > b.x0 && box.x0 < b.x1 && box.y1 > b.y0 && box.y0 < b.y1)) { placed = { box, lx, y, bx }; break; }
      }
      if (!placed) continue;
      boxes.push(placed.box);
      const { lx, y, bx } = placed, col = `rgb(${n.rgb})`;
      ctx.globalAlpha = hov ? 1 : n.pz > 0 ? 0.95 : 0.55;
      ctx.fillStyle = 'rgba(8,10,24,.78)'; ctx.fillRect(bx, y - 9, tw + 8, 18);
      ctx.fillStyle = col; ctx.fillRect(side > 0 ? bx : bx + tw + 6, y - 9, 2, 18);
      const x0 = side > 0 ? lx : lx - tw;
      ctx.textAlign = 'left';
      if (no) { ctx.font = fNo; ctx.fillStyle = text; ctx.fillText(no, x0, y + 4); }
      if (nm) { ctx.font = fNm; ctx.fillStyle = muted; ctx.fillText(nm, x0 + wNo + gap, y + 4); }
      ctx.globalAlpha = 1;
    }
    ctx.textAlign = 'left';
  },
};

// holographic case panel shown when you fly into a case
function sphereDetail(c) {
  const PC = PRIO_COLOR();
  const due = daysUntil(c.dueDate), legal = daysUntil(c.authorityExpires), court = daysUntil(c.courtDate);
  const si = stageIdx(c.stage);
  const pipe = S.meta.stages.map((st, i) => `<i class="${i < si ? 'done' : i === si ? 'cur' : ''}" title="${esc(st.label)}"></i>`).join('');
  const gauge = (d, label, col) => `<div class="sd-g">${ringGauge(d, 30, d !== null && d < 0 ? PC.critical : col, 38, '')}<div><small>${label}</small><b class="${d !== null && d < 0 ? 'bad' : ''}">${d === null ? '—' : d < 0 ? `${-d}d over` : d === 0 ? 'today' : `${d}d`}</b></div></div>`;
  const devs = (c.devices || []).slice().sort((a, b) => (b.bench ? 1 : 0) - (a.bench ? 1 : 0)).slice(0, 6).map((d) => `<div class="sd-dev"><span>${d.bench ? '⚡ ' : ''}${esc(devName(d))} <em>${devTasks(d).filter((t) => t.done).length}/${devTasks(d).length}</em></span><span class="muted">${esc(d.makeModel || d.type || '')}</span><span class="pill ${devPillCls(d.status)}">${esc(devStatusLabel(d.status))}</span></div>`).join('');
  const ord = (t) => { const dv = t._dev && findDev(c, t._dev); return dv && dv.bench ? 0 : 1; };
  const tasks = sortTasks(openTasks(c)).sort((a, b) => ord(a) - ord(b)).slice(0, 6).map((t) => { const d = daysUntil(t.due); return `<label class="sd-task"><input type="checkbox" class="check" data-action="toggle-task" data-case="${c.id}" data-dev="${t._dev || ''}" data-task="${t.id}"><span>${t.flag ? '⚑ ' : ''}${esc(t.text)}${t._dev ? ' ' + devChip(c, t._dev) : ''}</span>${d !== null ? `<em class="${d < 0 ? 'bad' : d <= 1 ? 'warn' : ''}">${d < 0 ? `${-d}d over` : d === 0 ? 'today' : `${d}d`}</em>` : ''}</label>`; }).join('');
  return `<div class="sd-inner" style="--h:${caseHue(c)};--pc:${PC[c.priority]}">
    <div class="sd-top">${sigil(c, 46, 'hero-sigil')}<div style="min-width:0;flex:1"><div class="sd-no">${esc(leadNo(c) || caseName(c))}</div>${leadNo(c) && caseName(c) ? `<div class="sd-name">${esc(caseName(c))}</div>` : ''}<div class="sd-sub">${caseSub(c)}</div></div>
      <button class="sd-x" data-sph="back" title="Back out (Esc)">✕</button></div>
    <div class="sd-pills">${prioPill(c.priority)}<span class="pill">${esc(stageLabel(c.stage))}</span>${c.onHold ? '<span class="pill warn">On hold</span>' : ''}${c.offense ? `<span class="pill">${esc(c.offense)}</span>` : ''}</div>
    <div class="sd-pipe">${pipe}</div>
    <div class="sd-gauges">${gauge(due, 'Case due', SPACE.acc)}${gauge(legal, esc(c.legalAuthority || 'Legal'), PC.high)}${court !== null ? gauge(court, 'Court', PC.medium) : ''}</div>
    <div class="sd-h">Open tasks <span>${openTasks(c).length}</span></div>
    <div class="sd-tasks">${tasks || '<div class="muted" style="font-size:12.5px">No open tasks.</div>'}</div>
    <div class="sd-h">Devices <span>${(c.devices || []).length}</span></div>
    <div class="sd-devs">${devs || '<div class="muted" style="font-size:12.5px">No devices yet.</div>'}</div>
    <div class="sd-act"><button class="btn primary" data-action="open-case" data-id="${c.id}">Open full case</button><button class="btn" data-sph="back">Back to galaxy</button></div>
  </div>`;
}
