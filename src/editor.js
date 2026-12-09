import { state, uid, notify, snapshot, pushSnapshot, activePage } from './state.js';
import { FONTS, LINE_HEIGHT, baselineRatio } from './fonts.js';
import { pdfjs, pageViewport, renderToNewCanvas } from './docs.js';

const $ = (id) => document.getElementById(id);
const scroller = $('scroller');
const stage = $('stage');
const empty = $('empty');
const formsLayer = $('forms-layer');
const hitsLayer = $('hits-layer');
const annLayer = $('ann-layer');

const RECT_TOOLS = {
  highlight: { mode: 'highlight', color: '#ffeb3b' },
  outline: { mode: 'outline', color: '#e53935' },
  whiteout: { mode: 'fill', color: '#ffffff' },
};
export const textStyle = { size: 14, font: 'sans', color: '#000000' };

let view = null;
let renderToken = 0;
let drag = null;
let onError = () => {};

export function initEditor({ reportError }) {
  onError = reportError;
  stage.addEventListener('pointerdown', onPointerDown);
  stage.addEventListener('pointermove', onPointerMove);
  stage.addEventListener('pointerup', onPointerUp);
  stage.addEventListener('pointercancel', onPointerCancel);
  stage.addEventListener('dblclick', (e) => {
    const el = e.target.closest('.ann-text');
    if (el && !el.isContentEditable) startEdit(el.dataset.id, snapshot());
  });
  new ResizeObserver(() => state.zoom === null && renderEditor()).observe(scroller);
}

const fitScale = (pageWidth) => Math.min(2, Math.max(0.2, (scroller.clientWidth - 48) / pageWidth));

export const currentScale = () => view?.scale ?? 1;

export async function renderEditor() {
  const token = ++renderToken;
  const page = activePage();
  empty.hidden = !!page;
  stage.hidden = !page;
  stage.dataset.tool = state.tool;
  if (!page) {
    view = null;
    return;
  }
  try {
    const src = state.sources.get(page.src);
    const pdfPage = await src.pdf.getPage(page.index + 1);
    if (token !== renderToken) return;
    const base = pageViewport(pdfPage, page.rotate, 1);
    const scale = state.zoom ?? fitScale(base.width);
    const key = `${page.src}:${page.index}:${base.rotation}:${scale.toFixed(4)}`;
    if (view?.key !== key) {
      const vp = pageViewport(pdfPage, page.rotate, scale);
      const [canvas, widgets] = await Promise.all([
        renderToNewCanvas(pdfPage, vp, pdfjs.AnnotationMode.ENABLE_FORMS),
        pdfPage.getAnnotations(),
      ]);
      if (token !== renderToken) return;
      stage.querySelector('canvas')?.remove();
      stage.prepend(canvas);
      stage.style.width = `${vp.width}px`;
      stage.style.height = `${vp.height}px`;
      view = { key, pdfPage, vp, scale, rotation: base.rotation, widgets, hits: null };
    }
    view.page = page;
    drawAnns();
    drawForms();
    drawHits();
  } catch (e) {
    onError(e);
  }
}

// ---- coordinates -------------------------------------------------------

function stagePoint(e) {
  const r = stage.getBoundingClientRect();
  return [e.clientX - r.left, e.clientY - r.top];
}

function pdfAt(vx, vy) {
  const [x, y] = view.vp.convertToPdfPoint(vx, vy);
  return { x, y, rot: view.rotation };
}

const boxToPdf = (vx, vy, vw, vh) => ({ ...pdfAt(vx, vy), w: vw / view.scale, h: vh / view.scale });

// How far the page has been rotated since the annotation was placed.
const turnOf = (a) => (((view.rotation - a.rot) % 360) + 360) % 360;

const findAnn = (id) => view?.page.anns.find((a) => a.id === id);

// ---- annotations -------------------------------------------------------

function drawAnns() {
  if (document.activeElement?.isContentEditable && annLayer.contains(document.activeElement)) return;
  annLayer.replaceChildren(...view.page.anns.map(annElement));
}

function annElement(a) {
  const s = view.scale;
  const [vx, vy] = view.vp.convertToViewportPoint(a.x, a.y);
  const el = document.createElement('div');
  el.className = `ann ann-${a.type}`;
  el.dataset.id = a.id;
  el.style.left = `${vx}px`;
  el.style.top = `${vy}px`;
  el.style.transform = `rotate(${turnOf(a)}deg)`;

  if (a.type === 'text') {
    el.textContent = a.text;
    el.dir = 'auto';
    el.style.font = `${a.size * s}px/${LINE_HEIGHT} ${FONTS[a.font].css}`;
    el.style.color = a.color;
  } else {
    el.style.width = `${a.w * s}px`;
    el.style.height = `${a.h * s}px`;
  }
  if (a.type === 'rect') {
    el.dataset.mode = a.mode;
    el.style.setProperty('--ann-color', a.color);
  } else if (a.type === 'image') {
    const img = document.createElement('img');
    img.src = a.src;
    img.alt = '';
    img.draggable = false;
    el.append(img);
  }
  if (a.id === state.selAnn) {
    el.classList.add('selected');
    const handle = document.createElement('span');
    handle.className = 'handle';
    el.append(handle);
  }
  return el;
}

function addAnn(a, before = snapshot()) {
  pushSnapshot(before);
  view.page.anns.push(a);
  state.selAnn = a.id;
  drawAnns();
}

function startEdit(id, before) {
  const el = annLayer.querySelector(`[data-id="${id}"]`);
  const a = findAnn(id);
  if (!el || !a) return;
  el.querySelector('.handle')?.remove();
  el.contentEditable = 'plaintext-only';
  el.focus();
  getSelection().selectAllChildren(el);
  el.addEventListener('input', () => {
    if (before) pushSnapshot(before);
    before = null;
    a.text = el.innerText.replace(/\n$/, '');
  });
  el.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') el.blur();
  });
  el.addEventListener('blur', () => {
    el.contentEditable = 'false';
    if (!a.text.trim()) {
      view.page.anns = view.page.anns.filter((x) => x !== a);
      state.selAnn = null;
    }
    notify();
  }, { once: true });
}

function addText(px, py) {
  const a = { id: uid(), type: 'text', ...pdfAt(px, py - textStyle.size * view.scale * 0.6), text: '', ...textStyle };
  addAnn(a);
  startEdit(a.id, null);
  notify();
}

function placeImage(px, py) {
  const { src, aspect } = state.pendingImage;
  const w = 160 * view.scale;
  const h = w * aspect;
  addAnn({ id: uid(), type: 'image', ...boxToPdf(px - w / 2, py - h / 2, w, h), src });
  state.tool = 'select';
  notify();
}

export function selectedAnn() {
  return findAnn(state.selAnn) ?? null;
}

export function updateSelectedAnn(patch) {
  const a = selectedAnn();
  if (!a) return;
  pushSnapshot(snapshot());
  Object.assign(a, patch);
  if (a.type === 'text') Object.assign(textStyle, { size: a.size, font: a.font, color: a.color });
  notify();
}

export function deleteSelectedAnn() {
  const a = selectedAnn();
  if (!a) return false;
  pushSnapshot(snapshot());
  view.page.anns = view.page.anns.filter((x) => x !== a);
  state.selAnn = null;
  notify();
  return true;
}

export function nudgeSelectedAnn(dx, dy) {
  const a = selectedAnn();
  if (!a) return false;
  pushSnapshot(snapshot());
  const [vx, vy] = view.vp.convertToViewportPoint(a.x, a.y);
  Object.assign(a, pdfAt(vx + dx, vy + dy), { rot: a.rot });
  notify();
  return true;
}

// ---- pointer -----------------------------------------------------------

function onPointerDown(e) {
  if (e.button !== 0 || !view || drag) return;
  const t = e.target;
  if (t.isContentEditable || t.closest('.forms-layer, .hit')) return;
  const [px, py] = stagePoint(e);
  const annEl = t.closest('.ann');
  const tool = state.tool;

  if (tool === 'text' && annEl?.classList.contains('ann-text')) {
    startEdit(annEl.dataset.id, snapshot());
    e.preventDefault();
  } else if (tool === 'text') {
    e.preventDefault();
    addText(px, py);
  } else if (tool === 'place') {
    placeImage(px, py);
  } else if (RECT_TOOLS[tool]) {
    const ghost = document.createElement('div');
    ghost.className = 'ann ann-rect ghost';
    ghost.dataset.mode = RECT_TOOLS[tool].mode;
    ghost.style.setProperty('--ann-color', RECT_TOOLS[tool].color);
    annLayer.append(ghost);
    drag = { kind: 'draw', start: [px, py], ghost };
  } else if (annEl) {
    const a = findAnn(annEl.dataset.id);
    drag = {
      kind: t.classList.contains('handle') ? 'resize' : 'move',
      id: a.id,
      start: [px, py],
      orig: { ...a },
      origWidth: annEl.offsetWidth,
      turn: turnOf(a),
      before: snapshot(),
    };
    if (state.selAnn !== a.id) {
      state.selAnn = a.id;
      notify();
    }
  } else if (state.selAnn) {
    state.selAnn = null;
    notify();
  }

  if (drag) {
    drag.pointerId = e.pointerId;
    drag.moved = false;
    stage.setPointerCapture(e.pointerId);
    e.preventDefault();
  }
}

function onPointerMove(e) {
  if (!drag || e.pointerId !== drag.pointerId) return;
  const [px, py] = stagePoint(e);
  const dx = px - drag.start[0];
  const dy = py - drag.start[1];
  if (!drag.moved && Math.hypot(dx, dy) < 3) return;
  if (!drag.moved && drag.before) pushSnapshot(drag.before);
  drag.moved = true;

  if (drag.kind === 'draw') {
    Object.assign(drag.ghost.style, {
      left: `${Math.min(px, drag.start[0])}px`,
      top: `${Math.min(py, drag.start[1])}px`,
      width: `${Math.abs(dx)}px`,
      height: `${Math.abs(dy)}px`,
    });
    return;
  }

  const a = findAnn(drag.id);
  const o = drag.orig;
  if (drag.kind === 'move') {
    const [vx, vy] = view.vp.convertToViewportPoint(o.x, o.y);
    const [x, y] = view.vp.convertToPdfPoint(vx + dx, vy + dy);
    Object.assign(a, { x, y });
  } else {
    // The handle drag is measured along the annotation's own axes, which differ once the page is rotated.
    const r = (-drag.turn * Math.PI) / 180;
    const lx = dx * Math.cos(r) - dy * Math.sin(r);
    const ly = dx * Math.sin(r) + dy * Math.cos(r);
    const s = view.scale;
    if (a.type === 'text') a.size = Math.min(300, Math.max(4, (o.size * (drag.origWidth + lx)) / drag.origWidth));
    else if (a.type === 'image') Object.assign(a, { w: Math.max(8, o.w + lx / s), h: (Math.max(8, o.w + lx / s) * o.h) / o.w });
    else Object.assign(a, { w: Math.max(4, o.w + lx / s), h: Math.max(4, o.h + ly / s) });
  }
  drawAnns();
}

function onPointerUp(e) {
  if (!drag || e.pointerId !== drag.pointerId) return;
  const d = drag;
  drag = null;
  if (d.kind === 'draw') {
    d.ghost.remove();
    const [px, py] = stagePoint(e);
    const w = Math.abs(px - d.start[0]);
    const h = Math.abs(py - d.start[1]);
    if (w < 4 || h < 4) return;
    const { mode, color } = RECT_TOOLS[state.tool];
    addAnn({ id: uid(), type: 'rect', mode, color, ...boxToPdf(Math.min(px, d.start[0]), Math.min(py, d.start[1]), w, h) });
  }
  if (d.moved || d.kind === 'draw') notify();
}

function onPointerCancel(e) {
  if (!drag || e.pointerId !== drag.pointerId) return;
  drag.ghost?.remove();
  drag = null;
  notify();
}

// ---- form fields -------------------------------------------------------

function drawForms() {
  if (formsLayer.contains(document.activeElement)) return;
  const src = state.sources.get(view.page.src);
  const values = src.fieldValues;
  const inputs = [];
  let before = null;
  const set = (name, value) => {
    if (before) pushSnapshot(before);
    before = null;
    values[name] = value;
  };

  for (const w of view.widgets) {
    if (w.subtype !== 'Widget' || !w.fieldName || w.pushButton || w.hidden) continue;
    const name = w.fieldName;
    let input;
    if (w.fieldType === 'Tx') {
      input = document.createElement(w.multiLine ? 'textarea' : 'input');
      input.value = values[name] ?? w.fieldValue ?? '';
      input.addEventListener('input', () => set(name, input.value));
    } else if (w.checkBox) {
      input = Object.assign(document.createElement('input'), { type: 'checkbox' });
      input.checked = values[name] ?? w.fieldValue === w.exportValue;
      input.addEventListener('change', () => set(name, input.checked));
    } else if (w.radioButton) {
      input = Object.assign(document.createElement('input'), { type: 'radio', name: `field:${name}` });
      input.checked = (values[name] ?? w.fieldValue) === w.buttonValue;
      input.addEventListener('change', () => input.checked && set(name, w.buttonValue));
    } else if (w.fieldType === 'Ch') {
      input = document.createElement('select');
      const current = [w.fieldValue].flat()[0];
      input.append(new Option('', ''));
      for (const o of w.options) input.append(new Option(o.displayValue, o.displayValue));
      input.value = values[name] ?? w.options.find((o) => o.exportValue === current)?.displayValue ?? '';
      input.addEventListener('change', () => set(name, input.value));
    } else continue;

    const [x1, y1] = view.vp.convertToViewportPoint(w.rect[0], w.rect[1]);
    const [x2, y2] = view.vp.convertToViewportPoint(w.rect[2], w.rect[3]);
    const h = Math.abs(y2 - y1);
    Object.assign(input.style, {
      left: `${Math.min(x1, x2)}px`,
      top: `${Math.min(y1, y2)}px`,
      width: `${Math.abs(x2 - x1)}px`,
      height: `${h}px`,
      fontSize: `${Math.max(6, Math.min(h * 0.7, 12 * view.scale))}px`,
    });
    input.className = 'field';
    input.disabled = !!w.readOnly;
    input.setAttribute('aria-label', w.alternativeText || name);
    input.addEventListener('focus', () => (before = snapshot()));
    inputs.push(input);
  }
  formsLayer.replaceChildren(...inputs);
}

// ---- edit existing text ------------------------------------------------

async function drawHits() {
  if (state.tool !== 'edittext') {
    hitsLayer.replaceChildren();
    return;
  }
  const v = view;
  v.hits ??= findTextRuns(v);
  const hits = await v.hits;
  if (view !== v || state.tool !== 'edittext') return;
  hitsLayer.replaceChildren(...hits.map((hit) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'hit';
    b.setAttribute('aria-label', `Replace “${hit.str}”`);
    Object.assign(b.style, {
      left: `${hit.left}px`,
      top: `${hit.top}px`,
      width: `${hit.width}px`,
      height: `${hit.bottom - hit.top}px`,
    });
    b.addEventListener('click', () => replaceText(hit));
    return b;
  }));
}

// Groups pdf.js text pieces into runs of words on the same line, in viewport pixels.
async function findTextRuns(v) {
  const content = await v.pdfPage.getTextContent();
  const runs = [];
  for (const item of content.items) {
    if (!item.str.trim()) continue;
    const t = pdfjs.Util.transform(v.vp.transform, item.transform);
    if (Math.abs(t[1]) > 0.01 || Math.abs(t[2]) > 0.01 || t[0] <= 0) continue;
    const size = Math.hypot(t[2], t[3]);
    const style = content.styles[item.fontName] ?? {};
    const ascent = style.ascent || 0.8;
    const descent = style.descent || -0.2;
    const font = style.fontFamily === 'serif' ? 'serif' : style.fontFamily === 'monospace' ? 'mono' : 'sans';
    const left = t[4];
    const baseline = t[5];
    const width = item.width * v.scale;
    const prev = runs.at(-1);
    const gap = prev ? left - (prev.left + prev.width) : 0;
    if (prev && Math.abs(prev.baseline - baseline) < size * 0.2 && Math.abs(prev.fontSize - size) < 1 && gap < size * 0.6 && gap > -size * 0.5) {
      if (gap > size * 0.15 && !prev.str.endsWith(' ') && !item.str.startsWith(' ')) prev.str += ' ';
      prev.str += item.str;
      prev.width = left + width - prev.left;
      prev.top = Math.min(prev.top, baseline - ascent * size);
      prev.bottom = Math.max(prev.bottom, baseline - descent * size);
    } else {
      runs.push({ str: item.str, left, baseline, width, fontSize: size, font, top: baseline - ascent * size, bottom: baseline - descent * size });
    }
  }
  return runs.filter((r) => r.str.trim() && r.width > 1);
}

function replaceText(hit) {
  const before = snapshot();
  const pad = hit.fontSize * 0.08;
  const cover = {
    id: uid(), type: 'rect', mode: 'fill', color: '#ffffff',
    ...boxToPdf(hit.left - pad, hit.top - pad, hit.width + 2 * pad, hit.bottom - hit.top + 2 * pad),
  };
  const top = hit.baseline - baselineRatio(hit.font) * hit.fontSize;
  const text = {
    id: uid(), type: 'text', ...pdfAt(hit.left, top),
    text: hit.str.trim(), size: hit.fontSize / view.scale, font: hit.font, color: '#000000',
  };
  pushSnapshot(before);
  view.page.anns.push(cover, text);
  state.selAnn = text.id;
  drawAnns();
  startEdit(text.id, null);
  notify();
}
