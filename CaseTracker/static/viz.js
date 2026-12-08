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
