import { FILTERS, filterById, defaultParams, process } from './filters.js?v=261214-2020';
import { Printer, buildJob, testPattern, describe } from './printer.js?v=261214-2020';
import { store, newId } from './store.js?v=261214-2020';

const VERSION = '261214-2020'; // set by stamp.py
const $ = id => document.getElementById(id);
const DPMM = 8;                         // 203 dpi ≈ 8 dots per mm
const PAGE_H = Math.round(297 * DPMM);  // A4 length

// ---------- settings ----------
const DEFAULTS = { width: 1728, proto: 'm832', block: 0, chunk: 128, delay: 20, wtype: 'auto', feed: 60, trim: true };
const settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem('stencil-print') || '{}') };
const saveSettings = () => localStorage.setItem('stencil-print', JSON.stringify(settings));
const pageW = () => Math.max(64, Math.floor(settings.width / 8) * 8);

// ---------- messages / log ----------
function log(msg) {
  $('log').textContent += `[${new Date().toLocaleTimeString()}] ${msg}\n`;
  $('log').scrollTop = $('log').scrollHeight;
}
function say(text, isError = false) {
  $('msg').textContent = text;
  $('msg').classList.toggle('err', isError);
  if (text) log(text);
}

// ---------- designs and items ----------
// design: { id, imageId, crop, filter, params: {filterId: {...}}, invert, thick, proc }  – shared by all copies
// item:   { d: design, flip, x, y (centre, dots), s (dots per source pixel), rot (rad) }
let items = [], sel = null;
const images = new Map(); // imageId → loaded <img> of the original photo
const imgOf = d => images.get(d.imageId);

const drawScale = it => it.s / it.d.proc.k;
const itemW = it => it.d.proc.canvas.width * drawScale(it);
const itemH = it => it.d.proc.canvas.height * drawScale(it);
const copiesOf = d => items.filter(it => it.d === d).length;

// Recently used results are kept so undo/redo and reopening a look are instant.
const procCache = new Map();
function reprocess(d) {
  d.params[d.filter] ??= defaultParams(filterById(d.filter));
  const key = JSON.stringify([d.imageId, d.crop, d.filter, d.params[d.filter], d.invert, d.thick]);
  let proc = procCache.get(key);
  if (proc) procCache.delete(key);
  else proc = process(imgOf(d), d.filter, d.params[d.filter], { invert: d.invert, thick: d.thick, crop: d.crop });
  procCache.set(key, proc);
  if (procCache.size > 12) procCache.delete(procCache.keys().next().value);
  d.proc = proc;
}

function addImage(imageId) {
  const d = { id: newId(), imageId, crop: null, filter: 'sketch', params: {}, invert: false, thick: 0, proc: null };
  reprocess(d);
  const it = { d, flip: false, x: 0, y: 0, s: 1, rot: 0 };
  const pw = pageW(), c = d.proc.canvas;
  it.s = Math.min((pw * 0.5) / c.width, (PAGE_H * 0.4) / c.height) * d.proc.k;
  const n = items.length;
  it.x = pw / 2 + (n % 3 - 1) * 60 * (n ? 1 : 0);
  it.y = Math.min(PAGE_H - itemH(it) / 2, itemH(it) / 2 + 60 + n * 60);
  items.push(it);
  select(it);
  commit();
}

// A copy shares its design: style and crop changes show up on every copy.
function duplicate(it) {
  const copy = { ...it, x: it.x + 70, y: it.y + 70 };
  items.push(copy);
  select(copy);
  commit();
}

function makeIndependent(it) {
  it.d = { ...it.d, id: newId(), params: structuredClone(it.d.params), crop: it.d.crop && { ...it.d.crop } };
  buildPanel();
  commit();
}

function removeItem(it) {
  items = items.filter(x => x !== it);
  select(null);
  commit();
}

function select(it) {
  sel = it;
  buildPanel();
  draw();
}

// ---------- undo / redo ----------
// The page is small once images are referenced by id, so every step is a full snapshot.
function serialize() {
  const designs = [...new Set(items.map(it => it.d))];
  return {
    designs: designs.map(({ id, imageId, crop, filter, params, invert, thick }) => ({ id, imageId, crop, filter, params, invert, thick })),
    items: items.map(({ d, flip, x, y, s, rot }) => ({ d: d.id, flip, x, y, s, rot })),
  };
}

function restore(state) {
  const byId = new Map();
  for (const sd of state.designs) {
    if (!images.has(sd.imageId)) continue; // image could not be loaded
    const d = { ...structuredClone(sd), proc: null };
    reprocess(d);
    byId.set(d.id, d);
  }
  items = state.items.filter(si => byId.has(si.d)).map(si => ({ ...si, d: byId.get(si.d) }));
}

let hist = [], hi = -1;

function updateHistoryButtons() {
  $('undo').disabled = hi <= 0;
  $('redo').disabled = hi >= hist.length - 1;
}

// Call after every finished change: records an undo step and schedules a save.
function commit() {
  const json = JSON.stringify(serialize());
  if (json === hist[hi]) return;
  hist = hist.slice(Math.max(0, hi - 98), hi + 1);
  hist.push(json);
  hi = hist.length - 1;
  updateHistoryButtons();
  scheduleSave();
}

function stepHistory(dir) {
  if (hist[hi + dir] === undefined) return;
  const idx = items.indexOf(sel);
  hi += dir;
  restore(JSON.parse(hist[hi]));
  select(items[idx] ?? null);
  updateHistoryButtons();
  scheduleSave();
}

// ---------- projects (saved automatically on this device) ----------
let project = null; // { id, name, created, saved }
let saveTimer = 0;

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 400);
}

function thumbnail() {
  const w = 150, c = document.createElement('canvas');
  c.width = w; c.height = Math.round(w * PAGE_H / pageW());
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.scale(w / pageW(), w / pageW());
  drawItems(g, items);
  return c.toDataURL('image/jpeg', 0.7);
}

async function saveNow() {
  clearTimeout(saveTimer);
  if (!project || hi < 0 || (!project.saved && !items.length)) return; // never store an untouched empty project
  try {
    await store.putProject({ id: project.id, name: project.name, created: project.created, updated: Date.now(),
      thumb: thumbnail(), state: JSON.parse(hist[hi]) });
    project.saved = true;
  } catch (e) { say(`Could not save the project: ${e.message}`, true); }
}

function projectChanged() {
  localStorage.setItem('stencil-print-project', project.id);
  $('projBtn').textContent = project.name;
  select(null);
  updateHistoryButtons();
}

function startProject() {
  const day = new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  project = { id: newId(), name: `Project ${day}`, created: Date.now(), saved: false };
  images.clear(); procCache.clear();
  items = []; hist = []; hi = -1;
  commit();
  projectChanged();
}

async function openProject(id) {
  await saveNow();
  const rec = await store.getProject(id);
  if (!rec) return startProject();
  images.clear(); procCache.clear();
  for (const r of await store.getImages(id)) {
    const img = new Image();
    img.src = URL.createObjectURL(new Blob([r.buf], { type: r.type }));
    try { await img.decode(); images.set(r.id, img); } catch { say('One image of this project could not be loaded', true); }
  }
  project = { id: rec.id, name: rec.name, created: rec.created, saved: true };
  restore(rec.state);
  hist = [JSON.stringify(serialize())]; hi = 0;
  projectChanged();
}

const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function renderProjects() {
  await saveNow();
  const list = (await store.listProjects()).sort((a, b) => b.updated - a.updated);
  $('projList').innerHTML = list.map(p => `
    <div class="proj${p.id === project.id ? ' current' : ''}" data-id="${p.id}">
      <img src="${p.thumb}" alt="">
      <div class="proj-main">
        <input class="proj-name" value="${esc(p.name)}" aria-label="Project name">
        <span class="hint">${new Date(p.updated).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
          · ${p.state.items.length} design${p.state.items.length === 1 ? '' : 's'}${p.id === project.id ? ' · open now' : ''}</span>
      </div>
      <button class="btn open"${p.id === project.id ? ' disabled' : ''}>Open</button>
      <button class="btn danger del">Delete</button>
    </div>`).join('') || '<p class="hint">Nothing saved yet. A project is saved automatically as soon as you add an image.</p>';

  $('projList').querySelectorAll('.proj').forEach(row => {
    const id = row.dataset.id;
    row.querySelector('.proj-name').onchange = async e => {
      const rec = await store.getProject(id);
      rec.name = e.target.value.trim() || rec.name;
      await store.putProject(rec);
      if (id === project.id) { project.name = rec.name; $('projBtn').textContent = rec.name; }
    };
    row.querySelector('.open').onclick = async () => { await openProject(id); $('projects').close(); };
    const del = row.querySelector('.del');
    del.onclick = async () => {
      if (!del.dataset.armed) { del.dataset.armed = '1'; del.textContent = 'Really delete?'; return; }
      await store.deleteProject(id);
      if (id === project.id) startProject();
      renderProjects();
    };
  });
}

// ---------- drawing ----------
const cv = $('page'), ctx = cv.getContext('2d');
const RULER = 24; // CSS px, ruler strip along the top and left of the page
let unit = 1;  // page dots per CSS pixel
let dpr = 1;

function layout() {
  const st = $('stage'), pad = 28;
  const availW = st.clientWidth - pad - RULER, availH = st.clientHeight - pad - RULER;
  const k = Math.min(availW / pageW(), availH / PAGE_H);
  const cssW = Math.max(50, Math.floor(pageW() * k)), cssH = Math.max(50, Math.floor(PAGE_H * k));
  dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.style.width = cssW + RULER + 'px'; cv.style.height = cssH + RULER + 'px';
  cv.width = Math.round((cssW + RULER) * dpr); cv.height = Math.round((cssH + RULER) * dpr);
  unit = pageW() / cssW;
  draw();
}

function placeItem(g, it) {
  g.translate(it.x, it.y);
  g.rotate(it.rot);
  const sc = drawScale(it);
  g.scale(sc * (it.flip ? -1 : 1), sc);
}

function drawItems(g, list) {
  for (const it of list) {
    g.save();
    placeItem(g, it);
    g.drawImage(it.d.proc.canvas, -it.d.proc.canvas.width / 2, -it.d.proc.canvas.height / 2);
    g.restore();
  }
}

// half-extents of the selected design's upright bounding box, in dots
const boundsOf = it => {
  const hw = itemW(it) / 2, hh = itemH(it) / 2, c = Math.abs(Math.cos(it.rot)), s = Math.abs(Math.sin(it.rot));
  return { ex: hw * c + hh * s, ey: hw * s + hh * c };
};

// Centimetre rulers; the selected design's extent is marked on both.
function drawRulers() {
  const g = ctx, R = RULER, mm = DPMM / unit; // CSS px per millimetre
  const W = cv.width / dpr, H = cv.height / dpr;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  g.fillStyle = '#2a2d35';
  g.fillRect(0, 0, W, R); g.fillRect(0, 0, R, H);
  if (sel) {
    const { ex, ey } = boundsOf(sel);
    g.fillStyle = '#3b82f688';
    g.fillRect(R + (sel.x - ex) / unit, 0, 2 * ex / unit, R);
    g.fillRect(0, R + (sel.y - ey) / unit, R, 2 * ey / unit);
    g.fillStyle = '#2a2d35'; g.fillRect(0, 0, R, R);
  }
  const minor = mm >= 3 ? 1 : mm * 5 >= 3 ? 5 : 10;
  const every = mm * 10 >= 20 ? 1 : mm * 10 >= 10 ? 2 : 5; // label every n cm
  g.strokeStyle = '#8b8fa0'; g.fillStyle = '#d5d8e2'; g.lineWidth = 1;
  g.font = '10px system-ui, sans-serif'; g.textBaseline = 'alphabetic';
  g.beginPath();
  const tick = m => R * (m % 10 === 0 ? 0.55 : m % 5 === 0 ? 0.36 : 0.2);
  for (let m = 0; m <= pageW() / DPMM; m += minor) {
    const x = Math.round(R + m * mm) + 0.5;
    g.moveTo(x, R); g.lineTo(x, R - tick(m));
    if (m && m % 10 === 0 && (m / 10) % every === 0) g.fillText(String(m / 10), x + 2, 10);
  }
  for (let m = 0; m <= PAGE_H / DPMM; m += minor) {
    const y = Math.round(R + m * mm) + 0.5;
    g.moveTo(R, y); g.lineTo(R - tick(m), y);
    if (m && m % 10 === 0 && (m / 10) % every === 0) g.fillText(String(m / 10), 2, y - 2);
  }
  g.stroke();
  g.fillStyle = '#8b8fa0'; g.fillText('cm', 4, 15);
}

const HANDLE_GAP = 34; // CSS px between the box and the rotate handle

let drawQueued = false;
function draw() {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => {
    drawQueued = false;
    drawRulers();
    const v = dpr / unit;
    ctx.setTransform(v, 0, 0, v, RULER * dpr, RULER * dpr);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, pageW(), PAGE_H);
    ctx.imageSmoothingQuality = 'high';
    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, pageW(), PAGE_H); ctx.clip(); // designs hanging off the page are cut, as in print
    drawItems(ctx, items);
    ctx.restore();
    if (!sel) return;
    const hw = itemW(sel) / 2, hh = itemH(sel) / 2;
    ctx.save();
    ctx.translate(sel.x, sel.y);
    ctx.rotate(sel.rot);
    ctx.strokeStyle = '#3b82f6'; ctx.fillStyle = '#fff';
    ctx.lineWidth = 1.5 * unit;
    ctx.setLineDash([6 * unit, 4 * unit]);
    ctx.strokeRect(-hw, -hh, hw * 2, hh * 2);
    ctx.setLineDash([]);
    ctx.beginPath(); ctx.moveTo(0, -hh); ctx.lineTo(0, -hh - HANDLE_GAP * unit); ctx.stroke();
    const dot = (x, y, fill) => {
      ctx.beginPath(); ctx.arc(x, y, 8 * unit, 0, 7);
      ctx.fillStyle = fill; ctx.fill(); ctx.stroke();
    };
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) dot(sx * hw, sy * hh, '#fff');
    dot(0, -hh - HANDLE_GAP * unit, '#3b82f6');
    ctx.restore();

    // floating size label, upright, under the design (above it when there is no room)
    const text = `${(hw * 2 / DPMM / 10).toFixed(1)} × ${(hh * 2 / DPMM / 10).toFixed(1)} cm`;
    const { ey } = boundsOf(sel), fs = 13 * unit, gap = 24 * unit;
    ctx.font = `600 ${fs}px system-ui, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const tw = ctx.measureText(text).width + 14 * unit, th = fs * 1.7;
    let ly = sel.y + ey + gap;
    if (ly + th / 2 > PAGE_H) ly = sel.y - ey - gap - (Math.abs(Math.sin(sel.rot)) < 0.5 && Math.cos(sel.rot) > 0 ? HANDLE_GAP * unit : 0);
    ly = Math.max(th / 2, Math.min(PAGE_H - th / 2, ly));
    const lx = Math.max(tw / 2, Math.min(pageW() - tw / 2, sel.x));
    ctx.fillStyle = '#1d4ed8';
    ctx.fillRect(lx - tw / 2, ly - th / 2, tw, th);
    ctx.fillStyle = '#fff';
    ctx.fillText(text, lx, ly + fs * 0.05);
    ctx.textAlign = 'start'; ctx.textBaseline = 'alphabetic';
  });
}

// ---------- pointer interaction ----------
const toPage = e => {
  const r = cv.getBoundingClientRect();
  return { x: (e.clientX - r.left - RULER) * unit, y: (e.clientY - r.top - RULER) * unit };
};
const toLocal = (it, p) => {
  const dx = p.x - it.x, dy = p.y - it.y, c = Math.cos(-it.rot), s = Math.sin(-it.rot);
  return { x: dx * c - dy * s, y: dx * s + dy * c };
};
const hits = (it, p) => {
  const l = toLocal(it, p);
  return Math.abs(l.x) <= itemW(it) / 2 && Math.abs(l.y) <= itemH(it) / 2;
};
const snapRot = a => {
  const q = Math.PI / 2, near = Math.round(a / q) * q;
  return Math.abs(a - near) < 0.035 ? near : a;
};
const clampScale = (it, s) => {
  const perDot = it.d.proc.k / it.d.proc.canvas.width; // scale that makes the design 1 dot wide
  return Math.max(40 * perDot, Math.min(s, pageW() * 3 * perDot));
};

const ptrs = new Map();
let gesture = null;

function startPinch() {
  const [a, b] = [...ptrs.values()];
  gesture = { mode: 'pinch', d0: Math.hypot(b.x - a.x, b.y - a.y) || 1, a0: Math.atan2(b.y - a.y, b.x - a.x),
    c0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, s0: sel.s, rot0: sel.rot, x0: sel.x, y0: sel.y };
}

cv.addEventListener('pointerdown', e => {
  cv.setPointerCapture(e.pointerId);
  const p = toPage(e);
  ptrs.set(e.pointerId, p);
  if (ptrs.size === 2 && sel) return startPinch();
  if (ptrs.size !== 1) return;

  if (sel) {
    const l = toLocal(sel, p), hw = itemW(sel) / 2, hh = itemH(sel) / 2, reach = 22 * unit;
    if (Math.hypot(l.x, l.y + hh + HANDLE_GAP * unit) < reach) {
      gesture = { mode: 'rotate', a0: Math.atan2(p.y - sel.y, p.x - sel.x), rot0: sel.rot };
      return;
    }
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      if (Math.hypot(l.x - sx * hw, l.y - sy * hh) < reach) {
        gesture = { mode: 'scale', d0: Math.hypot(p.x - sel.x, p.y - sel.y) || 1, s0: sel.s };
        return;
      }
    }
  }
  const hit = [...items].reverse().find(it => hits(it, p)) ?? null;
  if (hit !== sel) select(hit);
  gesture = hit ? { mode: 'move', p0: p, x0: hit.x, y0: hit.y } : null;
});

cv.addEventListener('pointermove', e => {
  if (!ptrs.has(e.pointerId) || !gesture || !sel) return;
  const p = toPage(e);
  ptrs.set(e.pointerId, p);
  const g = gesture;
  if (g.mode === 'move') {
    sel.x = g.x0 + p.x - g.p0.x; sel.y = g.y0 + p.y - g.p0.y;
  } else if (g.mode === 'scale') {
    sel.s = clampScale(sel, g.s0 * Math.hypot(p.x - sel.x, p.y - sel.y) / g.d0);
  } else if (g.mode === 'rotate') {
    sel.rot = snapRot(g.rot0 + Math.atan2(p.y - sel.y, p.x - sel.x) - g.a0);
  } else if (g.mode === 'pinch' && ptrs.size >= 2) {
    const [a, b] = [...ptrs.values()];
    sel.s = clampScale(sel, g.s0 * Math.hypot(b.x - a.x, b.y - a.y) / g.d0);
    sel.rot = snapRot(g.rot0 + Math.atan2(b.y - a.y, b.x - a.x) - g.a0);
    sel.x = g.x0 + (a.x + b.x) / 2 - g.c0.x; sel.y = g.y0 + (a.y + b.y) / 2 - g.c0.y;
  }
  syncGeometry();
  draw();
});

const endPointer = e => { ptrs.delete(e.pointerId); if (gesture) commit(); gesture = null; };
cv.addEventListener('pointerup', endPointer);
cv.addEventListener('pointercancel', endPointer);

// ---------- side panel ----------
const fmt = (v, step) => (step < 1 ? (+v).toFixed(step < 0.1 ? 2 : 1) : String(Math.round(v)));

function syncGeometry() {
  if (!sel || !$('gW')) return;
  if (document.activeElement !== $('gW')) $('gW').value = (itemW(sel) / DPMM / 10).toFixed(1);
  if (document.activeElement !== $('gR')) $('gR').value = Math.round(((sel.rot * 180 / Math.PI) % 360 + 360) % 360);
  $('gH').textContent = `${(itemH(sel) / DPMM / 10).toFixed(1)} cm high`;
}

let procTimer = 0;
function scheduleReprocess() {
  clearTimeout(procTimer);
  procTimer = setTimeout(() => { if (sel) { reprocess(sel.d); draw(); } }, 30);
}

function buildPanel() {
  const el = $('panel');
  if (!sel) {
    el.innerHTML = `<p class="hint">${items.length
      ? 'Tap a design to select it.'
      : 'Add an image to start. Drag to move it, use the corner dots to resize and the blue dot to rotate. On a touch screen, two fingers resize and rotate.'}</p>
      <p class="hint">Page: A4, ${(pageW() / DPMM / 10).toFixed(1)} × 29.7 cm</p>
      <p class="hint">Version ${VERSION}</p>`;
    return;
  }
  const it = sel, d = it.d, f = filterById(d.filter), n = copiesOf(d);
  d.params[d.filter] ??= defaultParams(f);
  const p = d.params[d.filter];
  el.innerHTML = `
    <h3>Stencil style</h3>
    <label><select id="fStyle">${FILTERS.map(x => `<option value="${x.id}"${x.id === d.filter ? ' selected' : ''}>${x.name}</option>`).join('')}</select></label>
    ${f.params.map(q => `<label><span>${q.label} <span class="val" id="v_${q.key}">${fmt(p[q.key], q.step)}</span></span>
      <input type="range" data-p="${q.key}" min="${q.min}" max="${q.max}" step="${q.step}" value="${p[q.key]}"></label>`).join('')}
    ${f.photo ? '' : `<label><span>Line thickness <span class="val" id="v_thick">${d.thick}</span></span>
      <input type="range" id="fThick" min="-3" max="5" step="1" value="${d.thick}"></label>`}
    <label class="check"><input type="checkbox" id="fInvert"${d.invert ? ' checked' : ''}> Invert black and white</label>
    <div class="btns">
      <button class="btn" id="bCrop">Crop…</button>
      <button class="btn" id="fReset">Reset style</button>
    </div>
    ${n > 1 ? `<p class="hint linked">Style and crop apply to all ${n} copies.
      <button class="btn small" id="bUnlink">Make this one independent</button></p>` : ''}
    <h3>Size and position</h3>
    <div class="two">
      <label>Width (cm)<input type="number" id="gW" step="0.1" min="0.5" inputmode="decimal"></label>
      <label>Rotation (°)<input type="number" id="gR" step="1" inputmode="numeric"></label>
    </div>
    <p class="hint" id="gH" style="margin:-4px 0 12px"></p>
    <div class="btns">
      <button class="btn" id="bDup">Duplicate</button>
      <button class="btn${it.flip ? ' on' : ''}" id="bFlip">Mirror</button>
      <button class="btn" id="bRot">Rotate 90°</button>
      <button class="btn" id="bFront">To front</button>
      <button class="btn" id="bCenter">Centre</button>
      <button class="btn danger" id="bDel">Delete</button>
    </div>`;
  syncGeometry();

  $('fStyle').onchange = e => { d.filter = e.target.value; reprocess(d); buildPanel(); draw(); commit(); };
  el.querySelectorAll('[data-p]').forEach(inp => inp.oninput = () => {
    const q = f.params.find(x => x.key === inp.dataset.p);
    p[q.key] = +inp.value;
    $('v_' + q.key).textContent = fmt(inp.value, q.step);
    scheduleReprocess();
  });
  if ($('fThick')) $('fThick').oninput = e => { d.thick = +e.target.value; $('v_thick').textContent = d.thick; scheduleReprocess(); };
  el.querySelectorAll('input[type=range]').forEach(inp => inp.onchange = commit);
  $('fInvert').onchange = e => { d.invert = e.target.checked; reprocess(d); draw(); commit(); };
  $('fReset').onclick = () => { d.params[d.filter] = defaultParams(f); d.thick = 0; d.invert = false; reprocess(d); buildPanel(); draw(); commit(); };
  $('bCrop').onclick = () => openCrop(d);
  if ($('bUnlink')) $('bUnlink').onclick = () => makeIndependent(it);
  $('gW').onchange = e => {
    const cm = parseFloat(e.target.value);
    if (cm > 0) it.s = clampScale(it, cm * 10 * DPMM * d.proc.k / d.proc.canvas.width);
    syncGeometry(); draw(); commit();
  };
  $('gR').onchange = e => { it.rot = (parseFloat(e.target.value) || 0) * Math.PI / 180; syncGeometry(); draw(); commit(); };
  $('bDup').onclick = () => duplicate(it);
  $('bFlip').onclick = () => { it.flip = !it.flip; $('bFlip').classList.toggle('on', it.flip); draw(); commit(); };
  $('bRot').onclick = () => { it.rot = snapRot(it.rot + Math.PI / 2); syncGeometry(); draw(); commit(); };
  $('bFront').onclick = () => { items = items.filter(x => x !== it).concat(it); draw(); commit(); };
  $('bCenter').onclick = () => { it.x = pageW() / 2; draw(); commit(); };
  $('bDel').onclick = () => removeItem(it);
}

// ---------- crop dialog ----------
// Works on the original photo, in source pixels. Drag a corner to resize, inside to move, outside to draw a new box.
const cropCv = $('cropCanvas'), cropCtx = cropCv.getContext('2d');
let crop = null; // { d, iw, ih, r: {x, y, w, h}, k (CSS px per source px), drag }

function openCrop(d) {
  const iw = imgOf(d).naturalWidth, ih = imgOf(d).naturalHeight;
  crop = { d, iw, ih, r: d.crop ? { ...d.crop } : { x: 0, y: 0, w: iw, h: ih }, k: 1, drag: null };
  $('cropDlg').showModal();
  const k = Math.min((window.innerWidth * 0.94 - 40) / iw, (window.innerHeight * 0.9 - 130) / ih);
  const cssW = Math.max(60, Math.floor(iw * k)), cssH = Math.max(60, Math.floor(ih * k));
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  cropCv.style.width = cssW + 'px'; cropCv.style.height = cssH + 'px';
  cropCv.width = Math.round(cssW * dpr); cropCv.height = Math.round(cssH * dpr);
  crop.k = cssW / iw;
  drawCrop();
}

function drawCrop() {
  const { d, iw, ih, r, k } = crop, g = cropCtx, v = cropCv.width / iw;
  g.setTransform(v, 0, 0, v, 0, 0);
  g.drawImage(imgOf(d), 0, 0, iw, ih);
  g.fillStyle = '#000a';
  g.beginPath(); g.rect(0, 0, iw, ih); g.rect(r.x, r.y, r.w, r.h); g.fill('evenodd');
  g.strokeStyle = '#3b82f6'; g.lineWidth = 2 / k;
  g.strokeRect(r.x, r.y, r.w, r.h);
  g.fillStyle = '#fff';
  for (const [x, y] of cropCorners(r)) { g.beginPath(); g.arc(x, y, 8 / k, 0, 7); g.fill(); g.stroke(); }
  $('cropInfo').textContent = `${Math.round(r.w)} × ${Math.round(r.h)} px`;
}

const cropCorners = r => [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]];
const cropPoint = e => {
  const b = cropCv.getBoundingClientRect(), cl = (v, max) => Math.max(0, Math.min(max, v));
  return { x: cl((e.clientX - b.left) / b.width * crop.iw, crop.iw), y: cl((e.clientY - b.top) / b.height * crop.ih, crop.ih) };
};

cropCv.addEventListener('pointerdown', e => {
  if (!crop || crop.drag) return;
  cropCv.setPointerCapture(e.pointerId);
  const p = cropPoint(e), r = crop.r, corners = cropCorners(r);
  const i = corners.findIndex(([x, y]) => Math.hypot(p.x - x, p.y - y) < 24 / crop.k);
  if (i >= 0) { const [ax, ay] = corners[(i + 2) % 4]; crop.drag = { id: e.pointerId, mode: 'corner', ax, ay }; }
  else if (p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h) crop.drag = { id: e.pointerId, mode: 'move', ox: p.x - r.x, oy: p.y - r.y };
  else crop.drag = { id: e.pointerId, mode: 'corner', ax: p.x, ay: p.y };
});
cropCv.addEventListener('pointermove', e => {
  const g = crop?.drag;
  if (!g || g.id !== e.pointerId) return;
  const p = cropPoint(e), r = crop.r;
  if (g.mode === 'move') {
    r.x = Math.max(0, Math.min(crop.iw - r.w, p.x - g.ox));
    r.y = Math.max(0, Math.min(crop.ih - r.h, p.y - g.oy));
  } else {
    crop.r = { x: Math.min(g.ax, p.x), y: Math.min(g.ay, p.y), w: Math.abs(p.x - g.ax), h: Math.abs(p.y - g.ay) };
  }
  drawCrop();
});
const endCrop = e => {
  if (!crop?.drag || crop.drag.id !== e.pointerId) return;
  crop.drag = null;
  if (crop.r.w < 12 || crop.r.h < 12) crop.r = { x: 0, y: 0, w: crop.iw, h: crop.ih }; // a tap, not a box
  drawCrop();
};
cropCv.addEventListener('pointerup', endCrop);
cropCv.addEventListener('pointercancel', endCrop);

$('cropReset').onclick = () => { crop.r = { x: 0, y: 0, w: crop.iw, h: crop.ih }; drawCrop(); };
$('cropCancel').onclick = () => $('cropDlg').close();
$('cropApply').onclick = () => {
  const { d, iw, ih } = crop;
  const r = { x: Math.round(crop.r.x), y: Math.round(crop.r.y), w: Math.round(crop.r.w), h: Math.round(crop.r.h) };
  d.crop = (r.w >= iw && r.h >= ih) ? null : r;
  reprocess(d);
  $('cropDlg').close();
  syncGeometry();
  draw();
  commit();
};

// ---------- page → 1-bit raster ----------
// Stencil designs are cut to pure black/white; "Original" designs are dithered.
function renderPage() {
  const w = pageW(), h = PAGE_H;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
  g.imageSmoothingQuality = 'high';
  drawItems(g, items);
  const img = g.getImageData(0, 0, w, h), d = img.data;

  // mask of pixels whose topmost content is a photo (those get dithered)
  let photoMask = null;
  if (items.some(it => it.d.proc.kind === 'photo')) {
    const m = document.createElement('canvas');
    m.width = w; m.height = h;
    const mg = m.getContext('2d', { willReadFrequently: true });
    for (const it of items) {
      mg.globalCompositeOperation = it.d.proc.kind === 'photo' ? 'source-over' : 'destination-out';
      drawItems(mg, [it]);
    }
    photoMask = mg.getImageData(0, 0, w, h).data;
  }

  const lum = new Float32Array(w * h);
  for (let i = 0; i < lum.length; i++) lum[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  const bw = w >> 3, bits = new Uint8Array(bw * h);
  let last = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, black = lum[i] < 128;
    if (black) { bits[y * bw + (x >> 3)] |= 0x80 >> (x & 7); last = y; }
    if (photoMask && photoMask[i * 4 + 3] > 127) { // Floyd–Steinberg
      const err = lum[i] - (black ? 0 : 255);
      if (x + 1 < w) lum[i + 1] += err * 7 / 16;
      if (y + 1 < h) {
        if (x > 0) lum[i + w - 1] += err * 3 / 16;
        lum[i + w] += err * 5 / 16;
        if (x + 1 < w) lum[i + w + 1] += err / 16;
      }
    }
    d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = black ? 0 : 255;
  }
  g.putImageData(img, 0, 0);
  return { bits, widthBytes: bw, height: h, lastRow: last, canvas: c };
}

// ---------- printing ----------
const printer = new Printer(log, updateConnection, text => say(text));

function updateConnection() {
  $('connect').textContent = printer.connected ? `● ${printer.name || 'Printer'}` : 'Connect printer';
  $('connect').classList.toggle('on', printer.connected);
  $('disconnect').disabled = !printer.connected;
  $('connect2').disabled = printer.connected;
}

async function ensureConnected() {
  if (printer.connected) return;
  if (!printer.supported) throw new Error('This browser has no Web Bluetooth (use Chrome, Edge or Bluefy)');
  try {
    await printer.connect($('showAll').checked);
  } catch (e) {
    if (e?.name === 'NotFoundError') throw e;
    log(`Connect failed while "${printer.stage}": ${describe(e)}`);
    throw new Error(`${printer.stage} failed: ${describe(e)}`);
  }
  say(`Connected to ${printer.name}`);
}

async function sendJob(raster, label) {
  const job = buildJob(raster, settings);
  say(`${label}: ${raster.widthBytes * 8}×${raster.height} dots, ${Math.round(job.length / 1024)} kB…`);
  $('progressBar').hidden = false; $('progress').value = 0;
  const t0 = performance.now();
  try {
    await printer.send(job, settings, v => { $('progress').value = v; });
    say(`Sent in ${((performance.now() - t0) / 1000).toFixed(0)} s`);
  } finally {
    $('progressBar').hidden = true;
  }
}

const guard = fn => async () => {
  try { await fn(); }
  catch (e) { if (e?.name !== 'NotFoundError') say(describe(e), true); } // NotFoundError = picker closed
};

$('print').onclick = guard(async () => {
  if (!items.length) throw new Error('Nothing on the page yet');
  await ensureConnected();
  const r = renderPage();
  if (r.lastRow < 0) throw new Error('The page is blank with these settings');
  if (settings.trim) r.height = Math.min(r.height, r.lastRow + 1 + 40);
  r.bits = r.bits.subarray(0, r.height * r.widthBytes);
  await sendJob(r, 'Printing');
});
$('connect').onclick = guard(async () => { if (printer.connected) $('settings').showModal(); else await ensureConnected(); });
$('connect2').onclick = guard(ensureConnected);
$('disconnect').onclick = () => printer.disconnect();
$('cancel').onclick = () => printer.cancel();
$('testPrint').onclick = guard(async () => { await ensureConnected(); await sendJob(testPattern(pageW()), 'Test pattern'); });
$('query').onclick = guard(async () => { await ensureConnected(); await printer.query(settings); });
// iPad browsers ignore download links, so there the image goes to the share sheet,
// or is shown full-size to be saved with a long press.
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
$('exportPng').onclick = guard(async () => {
  if (!items.length) throw new Error('Nothing on the page yet');
  const blob = await new Promise(res => renderPage().canvas.toBlob(res, 'image/png'));
  const name = `${project.name.replace(/[^\w\- ]+/g, '').trim() || 'stencil-page'}.png`;
  const url = URL.createObjectURL(blob);
  if (!isIOS) {
    const a = document.createElement('a');
    a.href = url; a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return say(`Saved ${name}`);
  }
  const file = new File([blob], name, { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; }
    catch (e) { if (e.name === 'AbortError') return; log(`Share failed: ${e.message}`); }
  }
  $('pngImg').src = url;
  $('pngDlg').showModal();
});
$('pngClose').onclick = () => $('pngDlg').close();

// ---------- header: projects, undo, redo ----------
$('undo').onclick = () => stepHistory(-1);
$('redo').onclick = () => stepHistory(1);
$('projBtn').onclick = guard(async () => { await renderProjects(); $('projects').showModal(); });
$('projClose').onclick = () => $('projects').close();
$('projNew').onclick = guard(async () => { await saveNow(); startProject(); $('projects').close(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) saveNow(); });
window.addEventListener('pagehide', () => { saveNow(); });

// ---------- settings dialog ----------
$('openSettings').onclick = () => $('settings').showModal();
document.querySelectorAll('[data-s]').forEach(inp => {
  const key = inp.dataset.s, isCheck = inp.type === 'checkbox';
  if (isCheck) inp.checked = settings[key]; else inp.value = settings[key];
  inp.onchange = () => {
    settings[key] = isCheck ? inp.checked : inp.type === 'number' ? (parseInt(inp.value, 10) || 0) : inp.value;
    saveSettings();
    if (key === 'width') { layout(); buildPanel(); }
  };
});
$('copyLog').onclick = () => navigator.clipboard?.writeText($('log').textContent);
$('clearLog').onclick = () => { $('log').textContent = ''; };
if (!printer.supported) $('unsupported').hidden = false;
$('version').textContent = `Version ${VERSION}`;
log(`Stencil Print version ${VERSION} · ${navigator.userAgent}`);

// ---------- image import ----------
$('file').onchange = async e => {
  for (const f of e.target.files) {
    try {
      const buf = await f.arrayBuffer();
      const img = new Image();
      img.src = URL.createObjectURL(f);
      await img.decode();
      const id = newId();
      images.set(id, img);
      await store.putImage({ id, project: project.id, type: f.type, buf })
        .catch(err => say(`This image will not survive a reload: ${err.message}`, true));
      addImage(id);
    } catch { say(`Could not read ${f.name}`, true); }
  }
  e.target.value = '';
};

window.addEventListener('keydown', e => {
  if (/INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName) || document.querySelector('dialog[open]')) return;
  const mod = e.ctrlKey || e.metaKey, key = e.key.toLowerCase();
  if (mod && key === 'z') { e.preventDefault(); stepHistory(e.shiftKey ? 1 : -1); }
  else if (mod && key === 'y') { e.preventDefault(); stepHistory(1); }
  else if (sel && (e.key === 'Delete' || e.key === 'Backspace')) removeItem(sel);
});
new ResizeObserver(layout).observe($('stage'));
updateConnection();
layout();

// open the project that was open last time, else the most recent one, else start fresh
(async () => {
  try {
    const list = await store.listProjects();
    const last = localStorage.getItem('stencil-print-project');
    const rec = list.find(p => p.id === last) ?? list.sort((a, b) => b.updated - a.updated)[0];
    if (rec) await openProject(rec.id); else startProject();
  } catch (e) {
    startProject();
    say(`Saving is not available in this browser: ${e.message}`, true);
  }
})();

// test hook: lets a page script add an image without the file picker (such images are not stored)
window.stencilPrint = {
  addTestImage(img) { const id = newId(); images.set(id, img); addImage(id); },
  renderPage, stepHistory, saveNow, get items() { return items; }, get project() { return project; },
};
