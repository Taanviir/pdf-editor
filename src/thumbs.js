import { state, notify, change } from './state.js';
import { pageViewport, renderToNewCanvas } from './docs.js';

const list = document.getElementById('page-list');
const THUMB_WIDTH = 150;
const canvasCache = new Map();
let drag = null;
let focusAfterRender = null;
let announce = () => {};

export function initThumbs(opts) {
  announce = opts.announce;
  list.addEventListener('pointerdown', onPointerDown);
  document.addEventListener('pointermove', onPointerMove);
  document.addEventListener('pointerup', onPointerUp);
  document.addEventListener('pointercancel', () => endDrag(false));
  document.addEventListener('keydown', (e) => drag && e.key === 'Escape' && endDrag(false));
}

export const clearThumbCache = () => canvasCache.clear();

async function thumbCanvas(page) {
  const src = state.sources.get(page.src);
  const key = `${page.src}:${page.index}:${page.rotate}`;
  if (!canvasCache.has(key)) {
    canvasCache.set(key, (async () => {
      const pdfPage = await src.pdf.getPage(page.index + 1);
      const scale = THUMB_WIDTH / pageViewport(pdfPage, page.rotate, 1).width;
      return renderToNewCanvas(pdfPage, pageViewport(pdfPage, page.rotate, scale));
    })());
  }
  return canvasCache.get(key);
}

export function renderThumbs() {
  if (drag) return;
  const items = state.pages.map((page, i) => {
    const li = document.createElement('li');
    li.className = 'page-item';
    li.dataset.id = page.id;
    li.classList.toggle('selected', state.selected.has(page.id));
    li.classList.toggle('active', state.active === page.id);

    const handle = document.createElement('button');
    handle.type = 'button';
    handle.className = 'drag-handle';
    handle.textContent = '⠿';
    handle.setAttribute('aria-label', `Page ${i + 1}: drag to reorder, or Alt+Up/Down`);

    const thumb = document.createElement('button');
    thumb.type = 'button';
    thumb.className = 'thumb';
    thumb.setAttribute('aria-pressed', String(state.selected.has(page.id)));
    thumb.setAttribute('aria-label', `Page ${i + 1}`);
    const frame = document.createElement('span');
    frame.className = 'thumb-frame';
    thumbCanvas(page).then((c) => frame.replaceChildren(copyCanvas(c)));
    const label = document.createElement('span');
    label.className = 'thumb-label';
    label.textContent = `${i + 1}${page.anns.length ? ' · edited' : ''}`;
    thumb.append(frame, label);
    thumb.addEventListener('click', (e) => selectPage(page.id, e));

    li.append(handle, thumb);
    return li;
  });
  list.replaceChildren(...items);
  if (focusAfterRender) {
    list.querySelector(`[data-id="${focusAfterRender}"] .drag-handle`)?.focus({ preventScroll: false });
    focusAfterRender = null;
  }
  list.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
}

// A canvas element can only live in one place; the cache keeps the original.
function copyCanvas(src) {
  const c = document.createElement('canvas');
  c.width = src.width;
  c.height = src.height;
  c.style.cssText = src.style.cssText;
  c.getContext('2d').drawImage(src, 0, 0);
  return c;
}

function selectPage(id, e) {
  const ids = state.pages.map((p) => p.id);
  if (e.shiftKey && state.active) {
    const [a, b] = [ids.indexOf(state.active), ids.indexOf(id)].sort((x, y) => x - y);
    state.selected = new Set(ids.slice(a, b + 1));
  } else if (e.ctrlKey || e.metaKey) {
    if (state.selected.has(id) && state.selected.size > 1) state.selected.delete(id);
    else state.selected.add(id);
  } else {
    state.selected = new Set([id]);
  }
  state.active = id;
  state.selAnn = null;
  notify();
}

export function movePage(id, delta) {
  const from = state.pages.findIndex((p) => p.id === id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= state.pages.length) return;
  change(() => {
    const [p] = state.pages.splice(from, 1);
    state.pages.splice(to, 0, p);
  });
  announce(`Page moved to position ${to + 1} of ${state.pages.length}`);
}

list.addEventListener('keydown', (e) => {
  const handle = e.target.closest('.drag-handle');
  if (!handle || !e.altKey || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
  e.preventDefault();
  const id = handle.closest('.page-item').dataset.id;
  focusAfterRender = id;
  movePage(id, e.key === 'ArrowUp' ? -1 : 1);
});

// ---- pointer reordering -------------------------------------------------

function onPointerDown(e) {
  const handle = e.target.closest('.drag-handle');
  if (!handle || e.button !== 0 || drag) return;
  const item = handle.closest('.page-item');
  drag = { item, pointerId: e.pointerId, startY: e.clientY, startScroll: list.scrollTop, lastY: e.clientY, target: null, raf: 0 };
  document.documentElement.classList.add('reordering');
  item.classList.add('lifted');
  e.preventDefault();
  drag.raf = requestAnimationFrame(autoScroll);
}

function onPointerMove(e) {
  if (!drag || e.pointerId !== drag.pointerId) return;
  drag.lastY = e.clientY;
  updateDrag();
}

function updateDrag() {
  const { item } = drag;
  item.style.translate = `0 ${drag.lastY - drag.startY + list.scrollTop - drag.startScroll}px`;
  const rect = list.getBoundingClientRect();
  const y = Math.min(Math.max(drag.lastY, rect.top), rect.bottom) - rect.top + list.scrollTop - list.clientTop;
  const siblings = [...list.children].filter((el) => el !== item);
  const next = siblings.find((el) => el.offsetTop + el.offsetHeight / 2 > y) ?? null;
  drag.target = next;
  const noop = next === item.nextElementSibling;
  if (noop) {
    delete list.dataset.drop;
    return;
  }
  const prev = next ? siblings[siblings.indexOf(next) - 1] : siblings.at(-1);
  const prevBottom = prev?.getBoundingClientRect().bottom ?? rect.top;
  const nextTop = next?.getBoundingClientRect().top ?? prevBottom + 8;
  list.dataset.drop = '';
  list.style.setProperty('--drop-y', `${(prevBottom + nextTop) / 2}px`);
  list.style.setProperty('--drop-x', `${rect.left + 12}px`);
  list.style.setProperty('--drop-w', `${rect.width - 24}px`);
}

function autoScroll(now) {
  if (!drag) return;
  const dt = drag.lastFrame ? Math.min(50, now - drag.lastFrame) : 16;
  drag.lastFrame = now;
  const rect = list.getBoundingClientRect();
  const zone = Math.min(drag.item.offsetHeight, rect.height / 3);
  let v = 0;
  if (drag.lastY < rect.top + zone) v = -Math.min(2, (rect.top + zone - drag.lastY) / zone);
  else if (drag.lastY > rect.bottom - zone) v = Math.min(2, (drag.lastY - (rect.bottom - zone)) / zone);
  if (v) {
    list.scrollTop += v * dt * 0.6;
    updateDrag();
  }
  drag.raf = requestAnimationFrame(autoScroll);
}

function onPointerUp(e) {
  if (!drag || e.pointerId !== drag.pointerId) return;
  endDrag(true);
}

function endDrag(commit) {
  if (!drag) return;
  const { item, target, raf } = drag;
  cancelAnimationFrame(raf);
  drag = null;
  item.style.translate = '';
  item.classList.remove('lifted');
  document.documentElement.classList.remove('reordering');
  delete list.dataset.drop;
  if (!commit || target === item.nextElementSibling) {
    if (!commit) announce('Reorder cancelled');
    return;
  }
  const id = item.dataset.id;
  const targetId = target?.dataset.id;
  change(() => {
    const p = state.pages.splice(state.pages.findIndex((x) => x.id === id), 1)[0];
    const at = targetId ? state.pages.findIndex((x) => x.id === targetId) : state.pages.length;
    state.pages.splice(at, 0, p);
  });
  announce(`Page moved to position ${state.pages.findIndex((x) => x.id === id) + 1}`);
}
