// Resizing the panels, in both views from 1280px wide (three columns; below that there is nothing to resize): each
// side column's inner edge sets its width and its foot its height (Needs attention's own, or the right column's: its
// panels then end above the foot), the edges between Agents, Activity and File locks set Agents' and File locks'
// heights (Activity takes the rest), and the Tasks panel's foot sets its height (docked, with 3D on: a size of its
// own). Each edge is a separator (index.html; drawn in board.css): dragged, or focused and moved with the arrow keys
// (Shift: further), Home / End for the smallest / largest, Enter or a double-click for the default; clicked without
// dragging, it shows two step buttons that move it as the arrow keys do. The sizes are
// remembered per board in this browser (state.js: sizes) and kept inside what the window leaves room for (on load, on
// a resize, after a fold), the saved size itself kept for a larger window again. Nothing saved, nothing is set: the
// layout is the one the CSS gives.

import './office.js';
import { $, nsKey, sizes, sizesSave } from './state.js';
import { boardView } from './office.js';

const WIDE = matchMedia('(min-width: 1280px)');
const SIDE_MIN = 240; // the narrowest side column the layout has (at 1280px)
const SIDE_MAX = 520;
const CENTRE_MIN = 680; // the centre column (top bar, task columns) never narrower: four task columns keep room for a title
const LEFT_MIN = 120; // Needs attention: its title bar and a few lines
const TASKS_MIN = 160; // the Tasks panel: its title bar, the column headings and a card (the docked window's floor in office.css)
const ROOM_MIN = 120; // 3D: the room kept in view under the docked Tasks window
const STEP = 16, STEP_BIG = 64;

const office = () => boardView === 'office';
// Each separator: the axis it moves along, which way makes its panel larger, its panel (or column) and its saved size.
const H = {
  left: { axis: 'x', dir: 1, box: 'o-left', key: 'left' },
  lefth: { axis: 'y', dir: 1, box: 'o-left', key: 'leftH' },
  right: { axis: 'x', dir: -1, box: 'o-rcol', key: 'right' },
  rcolh: { axis: 'y', dir: 1, box: 'o-rcol', key: 'rcolH' },
  agents: { axis: 'y', dir: 1, box: 'o-right', key: 'agents' },
  locks: { axis: 'y', dir: -1, box: 'o-locks', key: 'locks' },
  tasks: { axis: 'y', dir: 1, box: 'o-tasks', key: 'tasks' },
};
const keyOf = (k) => (k === 'tasks' && office() ? 'tasks3d' : H[k].key);
const root = document.documentElement;
const num = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
const saved = (key) => (num(sizes[key]) ? sizes[key] : null);
const clamp = (v, [lo, hi]) => Math.round(Math.min(hi, Math.max(lo, v)));
const tok = (n) => parseFloat(getComputedStyle(root).getPropertyValue(n)) || 12;
const rect = (e) => e.getBoundingClientRect();
const folded = (e) => e.classList.contains('folded');
const rcolPanels = () => ['o-right', 'o-act', 'o-locks'].map($).filter((p) => p.offsetHeight);
// A length the CSS gives (var(--dock), a min-height such as min(300px, 45%)) in px, measured in place.
function probe(css) {
  const p = document.createElement('div');
  p.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;top:0;left:0;width:0';
  p.style.height = css; return p;
}
function measure(css, inEl) { const p = probe(css); inEl.append(p); const v = p.getBoundingClientRect().height; p.remove(); return v; }
// The lengths range() measures, for every separator at once: Needs attention's largest height and each right-column
// panel's smallest. Their probes all go in before any is read and stay until done(), so the page is laid out once for
// all of them and the separators' sizes are read from that same layout (a probe per length, put in and taken out in
// turn, laid the page out again for each).
function lengths() {
  const col = $('o-rcol'), want = [['lefth', getComputedStyle($('o-left')).maxHeight, $('main')], ...['o-right', 'o-act', 'o-locks'].map((id) => [id, getComputedStyle($(id)).minHeight, col])];
  const ps = want.map(([, css, inEl]) => { const p = probe(css); inEl.append(p); return p; });
  const L = new Map(want.map(([k], i) => [k, ps[i].getBoundingClientRect().height]));
  return { L, done: () => { for (const p of ps) p.remove(); } };
}
const dockDefault = () => measure('var(--dock)', document.body);
// The right column's panels, top to the last one's foot.
const stackH = () => { const col = $('o-rcol'), ps = rcolPanels(); return ps.length ? rect(ps.at(-1)).bottom - rect(col).top : 0; };

// The smallest and largest size a separator's panel can have now, next to the others as they are. L: the lengths
// measured already (lengths()), if they were.
function range(k, L = null) {
  const g = tok('--gutter'), e = tok('--edge'), col = $('o-rcol');
  const minH = (p) => L?.get(p.id) ?? measure(getComputedStyle(p).minHeight, col);
  if (k === 'left' || k === 'right') {
    const room = rect($('main')).width - 2 * e - 2 * g - CENTRE_MIN;
    const other = rect(k === 'left' ? col : $('o-left')).width;
    return [SIDE_MIN, Math.max(SIDE_MIN, Math.floor(Math.min(SIDE_MAX, room - other)))];
  }
  if (k === 'lefth') return [LEFT_MIN, Math.max(LEFT_MIN, Math.floor(L?.get('lefth') ?? measure(getComputedStyle($('o-left')).maxHeight, $('main'))))];
  if (k === 'rcolh') {
    // Down to every open panel at its smallest (a folded one's title bar), up to the foot.
    const ps = rcolPanels();
    const lo = ps.reduce((s, p) => s + (folded(p) ? rect(p).height : minH(p)), 0) + Math.max(0, ps.length - 1) * g;
    const foot = office() ? rect($('main')).bottom : innerHeight;
    const hi = foot - e - rect(col).top;
    return [Math.ceil(lo), Math.max(Math.ceil(lo), Math.floor(hi))];
  }
  if (k === 'agents' || k === 'locks') {
    // Activity keeps its minimum (or its title bar, folded) next to the other one as it is.
    const box = $(H[k].box), other = $(k === 'agents' ? 'o-locks' : 'o-right'), act = $('o-act');
    const lo = Math.ceil(minH(box));
    const actMin = folded(act) ? rect(act).height : minH(act);
    const hi = col.clientHeight - (rcolPanels().length - 1) * g - actMin - (other.offsetHeight ? rect(other).height : 0);
    return [lo, Math.max(lo, Math.floor(hi))];
  }
  // Tasks: with 3D on, leaving some of the room in view; with 3D off the page scrolls, so up to a few screens.
  if (!office()) return [TASKS_MIN, Math.max(TASKS_MIN, 3 * innerHeight)];
  const roomH = rect($('office-view')).bottom - e - rect($('o-tasks')).top;
  return [TASKS_MIN, Math.max(TASKS_MIN, Math.floor(roomH - ROOM_MIN))];
}
// The size a separator's panel has now.
function cur(k) {
  if (k === 'rcolh') return Math.round(stackH());
  const r = rect($(H[k].box)); return Math.round(H[k].axis === 'x' ? r.width : r.height);
}

const setW = (name, v) => (v == null ? root.style.removeProperty(name) : root.style.setProperty(name, `${v}px`));
function setH(el, v) {
  if (v == null) { el.classList.remove('sized'); el.style.removeProperty('--rsz-h'); return; }
  el.classList.add('sized'); el.style.setProperty('--rsz-h', `${v}px`);
}
// A panel folding or opening (glide, helpers.js) is mid-way: its column's heights wait until it has landed.
const gliding = () => document.getAnimations?.().some((a) => a.id === 'glide' && a.playState === 'running');

// Applies the saved sizes, each kept inside what the window and the other panels leave it.
function rsApply() {
  const can = WIDE.matches && $('main').offsetWidth > 0;
  // Widths: the left column's first (a window made narrower takes from the right one), each leaving the centre its room.
  let l = saved('left'), r = saved('right');
  if (can) {
    const room = rect($('main')).width - 2 * tok('--edge') - 2 * tok('--gutter') - CENTRE_MIN, def = dockDefault();
    const hi = (other) => Math.max(SIDE_MIN, Math.min(SIDE_MAX, room - other));
    if (l != null) l = clamp(l, [SIDE_MIN, hi(r != null ? SIDE_MIN : def)]);
    if (r != null) r = clamp(r, [SIDE_MIN, hi(l ?? def)]);
  }
  const was = shown();
  setW('--dock-l', l); setW('--dock-r', r);
  // Heights: Needs attention; the right column, then Agents and File locks in it; the Tasks panel. A folded panel keeps
  // its size for when it opens (and the right column its height while Activity is folded: board.css sets it only with
  // Activity open, the one that fills it).
  if (can && gliding()) { rsSoon(); } else {
    const one = (k) => {
      const box = $(H[k].box); let v = saved(keyOf(k));
      // The Tasks panel's range doesn't depend on its own state: kept inside the room folded or expanded too, so it opens
      // or docks straight to the height it will keep.
      if (v != null && can && box.offsetHeight && (k === 'tasks' || !folded(box)) && !(k === 'rcolh' && folded($('o-act')))) v = clamp(v, range(k));
      setH(box, v);
    };
    for (const k of ['lefth', 'rcolh', 'agents', 'locks', 'tasks']) one(k);
    if (can) fitRcol();
  }
  if (can) { rsEnd(); ariaSoon(); }
  // A size kept inside a smaller window (the Tasks window's above all) changes what the 3D room is framed around.
  if (shown() !== was) changed();
}
// The sizes set now, as one string (to tell whether applying them changed any).
const shown = () => [root.style.getPropertyValue('--dock-l'), root.style.getPropertyValue('--dock-r'), ...['o-left', 'o-rcol', 'o-right', 'o-locks', 'o-tasks'].map((id) => $(id).style.getPropertyValue('--rsz-h'))].join();
// Sized Agents and File locks are exactly their height (they don't shrink with the column): when the column has less
// room than they and Activity's minimum need, File locks gives way first, then Agents, each down to its own minimum
// (what is shown changes, not what is saved, so a taller window brings their sizes back).
function fitRcol() {
  const col = $('o-rcol'), act = $('o-act'), g = tok('--gutter');
  const open = (id) => { const p = $(id); return p.offsetHeight && !folded(p) ? p : null; };
  const sized = ['o-locks', 'o-right'].map(open).filter((p) => p?.classList.contains('sized'));
  if (!sized.length) return;
  const ps = rcolPanels();
  const room = col.clientHeight - Math.max(0, ps.length - 1) * g;
  const actNeed = folded(act) ? rect(act).height : measure(getComputedStyle(act).minHeight, col);
  const others = ps.filter((p) => p !== act && !sized.includes(p)).reduce((s, p) => s + rect(p).height, 0);
  let over = sized.reduce((s, p) => s + parseFloat(p.style.getPropertyValue('--rsz-h')), 0) + actNeed + others - room;
  for (const p of sized) {
    if (over <= 0) break;
    const h = parseFloat(p.style.getPropertyValue('--rsz-h')), min = measure(getComputedStyle(p).minHeight, col);
    const to = Math.max(min, h - over); over -= h - to; p.style.setProperty('--rsz-h', `${Math.floor(to)}px`);
  }
}
let req = 0;
function rsSoon() { if (!req) req = requestAnimationFrame(() => { req = 0; rsApply(); }); }
// The right column's inner edge and foot reach as far down as its panels do.
let endReq = 0;
function rsEnd() {
  const col = $('o-rcol'), ps = rcolPanels();
  const end = ps.length ? `${Math.max(0, Math.round(rect(col).bottom - rect(ps.at(-1)).bottom))}px` : '0px';
  if (col.style.getPropertyValue('--rsz-end') !== end) col.style.setProperty('--rsz-end', end);
}
if ('ResizeObserver' in window) {
  // Any panel changing size (the page laid out, a panel opened or folded, the window resized, the top bar wrapping): the
  // right column's foot follows its panels, the separators' values and ranges are brought up to date, and once the
  // layout has been still for a moment the saved sizes are kept inside the room there is now. Only then: a redraw that
  // changes no size (a chat message, most live events) measures nothing here.
  const ro = new ResizeObserver(() => { if (!endReq) endReq = requestAnimationFrame(() => { endReq = 0; if (WIDE.matches) { rsEnd(); ariaSoon(true); } }); });
  for (const id of ['main', 'topbar', 'office-view', 'o-left', 'o-tasks', 'o-rcol', 'o-right', 'o-act', 'o-locks']) ro.observe($(id));
}
// A separator's value and range (aria-valuenow/min/max). Measuring them takes a layout or two each, so not on every
// frame of a fold: the one in use (focused, dragged) at once, all of them once the layout has been still for a moment
// (a timer, not a frame: it runs on a busy machine drawing few frames too), and each again as it gets focus (a
// keyboard user always reaches one with its value; the page starts hidden, before the sign-in, with none). Step
// buttons shown follow their separator.
let ariaT = 0;
const inUse = () => drag?.el || (document.activeElement?.matches?.('.rsz') ? document.activeElement : null);
// apply: the saved sizes are applied again then too (rsApply, which brings the values up to date in turn).
let applyStill = false;
function ariaSoon(apply = false) {
  const el = inUse(); if (el) aria(el.dataset.rsz);
  if (steps.el && !steps.hidden) place();
  applyStill ||= apply;
  clearTimeout(ariaT); ariaT = setTimeout(() => { const a = applyStill; applyStill = false; if (WIDE.matches) { if (a) rsApply(); else ariaAll(); } }, 120);
}
document.addEventListener('focusin', (ev) => { if (ev.target.matches?.('.rsz')) aria(ev.target.dataset.rsz); });
// All of them: only attributes are written, so the page is laid out once for all (lengths()).
function ariaAll() { const { L, done } = lengths(); try { for (const k of Object.keys(H)) aria(k, L); } finally { done(); } }
function aria(k, L) {
  const el = $(`rsz-${k}`); if (!el?.offsetWidth) return;
  const [lo, hi] = range(k, L), now = cur(k);
  el.setAttribute('aria-valuemin', String(lo)); el.setAttribute('aria-valuemax', String(hi)); el.setAttribute('aria-valuenow', String(now));
  el.setAttribute('aria-valuetext', `${now} pixels ${H[k].axis === 'x' ? 'wide' : 'tall'}`);
}

// What else follows a size (the 3D room's framing: panels.js).
let changed = () => {};
function rsOnChange(fn) { changed = fn; }
const pair = (k) => (k === 'agents' ? 'locks' : k === 'locks' ? 'agents' : null);
function set(k, v, save = true) {
  // An edge next to Activity trades height between Activity and that panel only: the panel on Activity's other side
  // (open, with no size of its own yet) is held at the height it has now. That size isn't the user's own: `held` names
  // it, so resetting the edge that set it (or cancelling its drag) takes it away again.
  const o = pair(k);
  if (o) {
    const ob = $(H[o].box);
    if (sizes.held === k) delete sizes.held; // now the user's own
    if (sizes[o] == null && ob.offsetHeight && !folded(ob)) { sizes[o] = cur(o); sizes.held = o; }
  }
  sizes[keyOf(k)] = clamp(v, range(k)); rsApply(); if (save) sizesSave(); changed();
}
function reset(k) {
  delete sizes[keyOf(k)];
  if (sizes.held === k) delete sizes.held;
  else if (pair(k) && sizes.held === pair(k)) { delete sizes[sizes.held]; delete sizes.held; }
  sizesSave(); rsApply(); changed();
}
// The docked 3D Tasks window's height when one is set (kept inside the room expanded too: panels.js oFrame frames the
// room under it as if docked).
function rsTasksH() { const t = $('o-tasks'); return office() && t.classList.contains('sized') ? parseFloat(t.style.getPropertyValue('--rsz-h')) || 0 : 0; }

// Dragging: the pointer is captured, so the drag goes on outside the separator (over the room, the page). One pointer
// at a time: a second one while dragging is ignored.
let drag = null;
document.addEventListener('pointerdown', (ev) => {
  const el = ev.target.closest?.('.rsz'); if (!el || ev.button !== 0 || drag) return;
  // A touch (no hover first) on a separator where it lies over a control: let through at once, the tap is the
  // control's (Chrome hit-tests a tap's click where it ends).
  const ctl = under(el, ev.clientX, ev.clientY);
  if (ctl) { thruOn(el, ctl); return; }
  const k = el.dataset.rsz;
  try { el.setPointerCapture(ev.pointerId); } catch {}
  drag = { k, el, id: ev.pointerId, x: ev.clientX, y: ev.clientY, v: cur(k), was: JSON.stringify(sizes), moved: false };
  el.classList.add('on'); root.classList.add(`rsz-drag-${H[k].axis}`);
});
document.addEventListener('pointermove', (ev) => {
  if (!drag) { thruCheck(ev); return; }
  if (ev.pointerId !== drag.id) return;
  const d = H[drag.k].axis === 'x' ? ev.clientX - drag.x : ev.clientY - drag.y;
  if (!drag.moved && Math.abs(d) < 2) return;
  if (!drag.moved) stepsHide();
  drag.moved = true; set(drag.k, drag.v + H[drag.k].dir * d, false);
});
// A drag ended: kept (the pointer let go), or cancelled (Escape, the browser taking the pointer over, the capture
// lost): then every size is as it was before it, the one held for the other panel too. Let go without moving, the
// separator shows its step buttons.
function dragEnd(cancel = false) {
  const { el, was, moved, x, y } = drag; drag = null;
  el.classList.remove('on'); root.classList.remove('rsz-drag-x', 'rsz-drag-y');
  if (!moved) { if (!cancel) stepsShow(el, x, y); return; }
  if (cancel) { for (const key of Object.keys(sizes)) delete sizes[key]; Object.assign(sizes, JSON.parse(was)); rsApply(); changed(); }
  sizesSave();
}
document.addEventListener('pointerup', (ev) => { if (drag && ev.pointerId === drag.id) dragEnd(); });
// Chrome can start dragging a task card (HTML drag and drop) from under a separator being dragged, which takes the
// pointer away (pointercancel): none starts while a separator is.
document.addEventListener('dragstart', (ev) => { if (drag) ev.preventDefault(); }, true);
for (const t of ['pointercancel', 'lostpointercapture']) document.addEventListener(t, (ev) => { if (drag && ev.pointerId === drag.id) dragEnd(true); }, true);
document.addEventListener('dblclick', (ev) => { const el = ev.target.closest?.('.rsz'); if (el) { ev.preventDefault(); reset(el.dataset.rsz); } });
// The arrow keys (and the step buttons) move the edge; Shift: further.
const step = (k, by, big) => set(k, cur(k) + H[k].dir * by * (big ? STEP_BIG : STEP));
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && drag) { dragEnd(true); ev.preventDefault(); return; }
  const el = ev.target.closest?.('.rsz'); if (!el || ev.altKey || ev.ctrlKey || ev.metaKey) return;
  const k = el.dataset.rsz, h = H[k];
  const by = (h.axis === 'x' ? { ArrowLeft: -1, ArrowRight: 1 } : { ArrowUp: -1, ArrowDown: 1 })[ev.key];
  if (by) step(k, by, ev.shiftKey);
  else if (ev.key === 'Home') set(k, range(k)[0]);
  else if (ev.key === 'End') set(k, range(k)[1]);
  else if (ev.key === 'Enter') reset(k);
  else if (ev.key === 'Escape' && !steps.hidden) stepsHide();
  else return;
  ev.preventDefault();
});

// A separator's 24px reach past its gutter into the panels on either side: where a control lies under it there (a
// button, a card, an agent's row), the pointer is the control's. Hovered there, the separator lets the pointer through
// (.thru) until it leaves the control.
const CTL = 'a[href], button, input, select, textarea, summary, label, [role="button"], [role="tab"], [role="link"], [role="option"], [role="menuitem"], [draggable="true"], [tabindex="0"]:not(.rsz, [role="log"])';
function under(el, x, y) {
  const e = document.elementsFromPoint(x, y).find((n) => n !== el && !el.contains(n));
  const c = e?.closest(CTL); return c && !c.contains(el) ? c : null;
}
let thru = null;
function thruOn(el, ctl) { thruOff(); el.classList.add('thru'); thru = { el, ctl }; }
function thruOff() { if (thru) { thru.el.classList.remove('thru'); thru = null; } }
function thruCheck(ev) {
  if (thru && thru.ctl.contains(ev.target)) return;
  // Off the control: the separator (let through until now) may be what is under the pointer.
  const was = thru; thruOff();
  const el = (was ? document.elementFromPoint(ev.clientX, ev.clientY) : ev.target)?.closest?.('.rsz'); if (!el) return;
  const ctl = under(el, ev.clientX, ev.clientY); if (ctl) thruOn(el, ctl);
}
document.addEventListener('pointerover', (ev) => { if (!drag) thruCheck(ev); });

// Resizing without dragging (a pointer alone, WCAG 2.5.7): a separator clicked (or tapped) without moving shows two
// step buttons across its line, each moving the edge one step its way, as the arrow keys do; they go when the
// separator loses focus. They don't take focus (the keyboard has the arrow keys).
const steps = { el: null, sep: null, at: 0, hidden: true };
function stepsShow(el, x, y) {
  if (!steps.el) {
    const d = document.createElement('div'); d.className = 'rsz-steps'; d.hidden = true;
    d.innerHTML = '<button type="button" class="ghost icon" tabindex="-1" data-by="-1"></button><button type="button" class="ghost icon" tabindex="-1" data-by="1"></button>';
    d.addEventListener('pointerdown', (ev) => ev.preventDefault()); // the separator keeps focus
    d.addEventListener('click', (ev) => { const b = ev.target.closest('button'); if (b && steps.sep) { step(steps.sep.dataset.rsz, Number(b.dataset.by), ev.shiftKey); place(); } });
    document.body.append(d); steps.el = d;
  }
  const k = el.dataset.rsz, x2 = H[k].axis === 'x', name = el.getAttribute('aria-label');
  const words = x2 ? ['left', 'right'] : ['up', 'down'];
  steps.el.classList.toggle('x', x2);
  steps.el.querySelectorAll('button').forEach((b, i) => {
    b.setAttribute('aria-label', `${name}: move ${words[i]}`); b.title = `Move ${words[i]}`;
    b.innerHTML = `<svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><path d="${x2 ? (i ? 'M6 3l5 5-5 5' : 'M10 3L5 8l5 5') : (i ? 'M3 6l5 5 5-5' : 'M3 10l5-5 5 5')}" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  });
  if (document.activeElement !== el) el.focus({ preventScroll: true });
  steps.sep = el; steps.at = x2 ? y : x; steps.hidden = false; steps.el.hidden = false; el.classList.add('steps');
  place();
}
function stepsHide() { if (steps.hidden) return; steps.hidden = true; steps.el.hidden = true; steps.sep?.classList.remove('steps'); steps.sep = null; }
// Across the separator's line, next to where it was clicked (inside it).
function place() {
  const el = steps.sep; if (!el?.offsetWidth) { stepsHide(); return; }
  const r = rect(el), S = steps.el.style, b = steps.el.firstElementChild.offsetWidth || 24, n = 2 * b + 2;
  // Just past the pointer (a second click of a double-click lands on the separator, not on them), or before it where
  // there's no room past it.
  const along = (lo, hi) => { const g = 8; const v = steps.at + g + b <= hi ? steps.at + g : steps.at - g - b; return Math.min(hi - b, Math.max(lo, v)); };
  if (H[el.dataset.rsz].axis === 'x') { S.left = `${Math.round(r.left + r.width / 2 - n / 2)}px`; S.top = `${Math.round(along(r.top, r.bottom))}px`; }
  else { S.top = `${Math.round(r.top + r.height / 2 - n / 2)}px`; S.left = `${Math.round(along(r.left, r.right))}px`; }
}
document.addEventListener('focusout', (ev) => { if (ev.target === steps.sep) stepsHide(); });
addEventListener('scroll', () => { if (!steps.hidden) place(); }); // the page scrolled: they go with the separator

// A window resized (before it is drawn) or crossing 1280px, and another tab of this board resizing a panel.
addEventListener('resize', () => { stepsHide(); rsApply(); });
WIDE.addEventListener?.('change', rsApply);
addEventListener('storage', (e) => {
  if (e.key !== nsKey('board-sizes')) return;
  let v = {}; try { v = JSON.parse(e.newValue || '{}') || {}; } catch {}
  for (const k of Object.keys(sizes)) delete sizes[k];
  if (v && typeof v === 'object') Object.assign(sizes, v);
  rsApply(); changed();
});
rsApply();

export { rsApply, rsOnChange, rsSoon, rsTasksH };
