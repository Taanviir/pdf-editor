import { state, uid, subscribe, notify, change, undo, redo, canUndo, canRedo, isDirty, markSaved, resetDocument } from './state.js';
import { loadFile, blankSource, forgetBlankSource, download } from './docs.js';
import { buildPdf, shrinkPdf, splitPdf, pageImages } from './export.js';
import { initEditor, renderEditor, currentScale, selectedAnn, updateSelectedAnn, deleteSelectedAnn, nudgeSelectedAnn } from './editor.js';
import { initThumbs, renderThumbs, movePage, clearThumbCache } from './thumbs.js';
import { initSignaturePad } from './signature.js';

const $ = (id) => document.getElementById(id);
const statusEl = $('status');
let statusTimer = 0;

function status(msg, { sticky = false } = {}) {
  clearTimeout(statusTimer);
  statusEl.textContent = msg;
  if (!sticky) statusTimer = setTimeout(() => (statusEl.textContent = ''), 6000);
}

function reportError(e) {
  console.error(e);
  status(`Error: ${e?.message ?? e}`, { sticky: true });
}

// ---- opening files ------------------------------------------------------

async function addFiles(files) {
  const loaded = [];
  for (const file of files) {
    try {
      status(`Opening ${file.name}…`, { sticky: true });
      loaded.push(await loadFile(file));
    } catch (e) {
      reportError(e);
    }
  }
  if (!loaded.length) return;
  const newPages = [];
  for (const src of loaded) {
    state.sources.set(src.id, src);
    for (let index = 0; index < src.pdf.numPages; index++) newPages.push({ id: uid(), src: src.id, index, rotate: 0, anns: [] });
  }
  const wasEmpty = !state.pages.length;
  change(() => {
    state.pages.push(...newPages);
    if (!state.active) {
      state.active = newPages[0].id;
      state.selected = new Set([state.active]);
    }
  });
  // Opening files into an empty editor isn't work worth warning about; merging into a document is.
  if (wasEmpty) markSaved();
  const encrypted = loaded.filter((s) => s.encrypted).map((s) => s.name);
  if (encrypted.length) {
    status(`${encrypted.join(', ')} is encrypted. Export may come out blank; decrypt it first with: qpdf --decrypt in.pdf out.pdf`, { sticky: true });
  } else {
    status(`Added ${newPages.length} page${newPages.length === 1 ? '' : 's'}`);
  }
}

$('open-btn').addEventListener('click', () => $('open-input').click());
$('empty-open').addEventListener('click', () => $('open-input').click());
$('open-input').addEventListener('change', (e) => {
  addFiles([...e.target.files]);
  e.target.value = '';
});

const dropOverlay = $('drop-overlay');
let dragDepth = 0;
const hasFiles = (e) => e.dataTransfer?.types.includes('Files');
window.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  dragDepth++;
  dropOverlay.hidden = false;
});
window.addEventListener('dragleave', (e) => {
  if (hasFiles(e) && --dragDepth <= 0) {
    dragDepth = 0;
    dropOverlay.hidden = true;
  }
});
window.addEventListener('dragover', (e) => hasFiles(e) && e.preventDefault());
window.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  dropOverlay.hidden = true;
  addFiles([...e.dataTransfer.files]);
});

// ---- page actions -------------------------------------------------------

const selectedPages = () => state.pages.filter((p) => state.selected.has(p.id));

const pageActions = {
  'rotate-left': () => change(() => selectedPages().forEach((p) => (p.rotate = (p.rotate + 270) % 360))),
  'rotate-right': () => change(() => selectedPages().forEach((p) => (p.rotate = (p.rotate + 90) % 360))),
  up: () => movePage(state.active, -1),
  down: () => movePage(state.active, 1),
  duplicate: () => change(() => {
    const copies = [];
    for (const p of selectedPages()) {
      const copy = { ...structuredClone(p), id: uid() };
      copy.anns.forEach((a) => (a.id = uid()));
      state.pages.splice(state.pages.indexOf(p) + 1, 0, copy);
      copies.push(copy.id);
    }
    state.selected = new Set(copies);
    state.active = copies.at(-1);
  }),
  blank: async () => {
    const src = await blankSource();
    state.sources.set(src.id, src);
    const page = { id: uid(), src: src.id, index: 0, rotate: 0, anns: [] };
    change(() => {
      const at = state.pages.findIndex((p) => p.id === state.active);
      state.pages.splice(at + 1, 0, page);
      state.active = page.id;
      state.selected = new Set([page.id]);
    });
  },
  delete: () => {
    const doomed = state.selected;
    if (!doomed.size) return;
    const n = doomed.size;
    change(() => {
      const idx = state.pages.findIndex((p) => doomed.has(p.id));
      state.pages = state.pages.filter((p) => !doomed.has(p.id));
      state.active = state.pages[Math.min(idx, state.pages.length - 1)]?.id ?? null;
      state.selected = new Set(state.active ? [state.active] : []);
      state.selAnn = null;
    });
    status(`Deleted ${n} page${n === 1 ? '' : 's'}. Ctrl+Z to undo.`);
  },
};

document.querySelectorAll('[data-page-action]').forEach((b) =>
  b.addEventListener('click', () => state.pages.length && pageActions[b.dataset.pageAction]()),
);

// ---- tools --------------------------------------------------------------

const imageInput = $('image-input');
const signature = initSignaturePad({
  onUse: (src, aspect) => {
    state.pendingImage = { src, aspect };
    setTool('place');
    status('Click on the page to place the signature');
  },
});

function setTool(tool) {
  if (tool === 'image') return imageInput.click();
  if (tool === 'signature') return signature.open();
  state.tool = tool;
  state.selAnn = null;
  notify();
}

$('tools').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tool]');
  if (b) setTool(b.dataset.tool);
});

imageInput.addEventListener('change', async () => {
  const file = imageInput.files[0];
  imageInput.value = '';
  if (!file) return;
  try {
    state.pendingImage = await imageForPlacing(file);
    setTool('place');
    status('Click on the page to place the image');
  } catch (e) {
    reportError(e);
  }
});

const MAX_IMAGE_SIDE = 2000;

async function imageForPlacing(file) {
  const bitmap = await createImageBitmap(file);
  const s = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * s);
  canvas.height = Math.round(bitmap.height * s);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const keepAlpha = file.type === 'image/png' || file.type === 'image/webp' || file.type === 'image/gif';
  return {
    src: keepAlpha ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.9),
    aspect: canvas.height / canvas.width,
  };
}

// ---- selected annotation properties ------------------------------------

const props = $('props');
$('prop-color').addEventListener('change', (e) => updateSelectedAnn({ color: e.target.value }));
$('prop-size').addEventListener('change', (e) => {
  const size = Number(e.target.value);
  if (size >= 4 && size <= 300) updateSelectedAnn({ size });
});
$('prop-font').addEventListener('change', (e) => updateSelectedAnn({ font: e.target.value }));
$('prop-delete').addEventListener('click', deleteSelectedAnn);

function renderProps() {
  const a = selectedAnn();
  props.hidden = !a || a.type === 'image';
  if (props.hidden) return;
  $('prop-color').value = a.color;
  props.classList.toggle('is-text', a.type === 'text');
  if (a.type === 'text') {
    $('prop-size').value = Math.round(a.size * 10) / 10;
    $('prop-font').value = a.font;
  }
}

// ---- zoom ---------------------------------------------------------------

const setZoom = (z) => {
  state.zoom = z && Math.min(5, Math.max(0.2, z));
  notify();
};
$('zoom-in').addEventListener('click', () => setZoom(currentScale() * 1.25));
$('zoom-out').addEventListener('click', () => setZoom(currentScale() / 1.25));
$('zoom-fit').addEventListener('click', () => setZoom(null));

// ---- export -------------------------------------------------------------

const exportDialog = $('export-dialog');
const exportForm = $('export-form');

$('export-btn').addEventListener('click', () => {
  $('export-selected-count').textContent = state.selected.size;
  const name = exportForm.elements.filename;
  if (!name.value) name.value = `${state.sources.get(state.pages[0].src).name}-edited`;
  exportDialog.showModal();
});

exportDialog.addEventListener('close', () => {
  const choice = exportDialog.returnValue;
  exportDialog.returnValue = '';
  if (choice === 'export') runExport(Object.fromEntries(new FormData(exportForm))).catch(reportError);
});

async function runExport(opts) {
  const pages = opts.range === 'selected' ? selectedPages() : state.pages;
  if (!pages.length) return status('No pages to export');
  const name = opts.filename.trim().replace(/\.pdf$/i, '') || 'document';
  const dpi = Number(opts.dpi);
  const quality = Number(opts.quality);
  status('Exporting…', { sticky: true });

  let { bytes, warnings } = await buildPdf(pages, state.sources);
  if (opts.shrink && (opts.format === 'pdf' || opts.format === 'split')) {
    const before = bytes.length;
    status('Shrinking…', { sticky: true });
    const smaller = await shrinkPdf(bytes, { dpi, quality });
    if (smaller.length < before) bytes = smaller;
    else warnings.push('Shrinking would have made the file bigger, so the original was kept.');
  }

  if (opts.format === 'pdf') {
    download(bytes, `${name}.pdf`, 'application/pdf');
    warnings.unshift(`Saved ${name}.pdf (${formatSize(bytes.length)})`);
  } else if (opts.format === 'split') {
    const parts = await splitPdf(bytes, Math.max(1, Number(opts.every) || 1));
    for (const p of parts) {
      const range = p.from === p.to ? p.from : `${p.from}-${p.to}`;
      download(p.bytes, `${name}-p${range}.pdf`, 'application/pdf');
    }
    warnings.unshift(`Saved ${parts.length} files`);
  } else {
    const type = `image/${opts.format}`;
    let n = 0;
    for await (const { blob } of pageImages(bytes, { dpi, type, quality })) {
      download(blob, `${name}-p${++n}.${opts.format === 'jpeg' ? 'jpg' : 'png'}`);
    }
    warnings.unshift(`Saved ${n} image${n === 1 ? '' : 's'}`);
  }
  if (pages === state.pages) markSaved();
  status(warnings.join(' · '), { sticky: warnings.length > 1 });
}

// ---- closing ------------------------------------------------------------

const closeDialog = $('close-dialog');

function closeDocument() {
  for (const src of state.sources.values()) src.pdf.loadingTask.destroy();
  forgetBlankSource();
  clearThumbCache();
  exportForm.elements.filename.value = '';
  resetDocument();
  status('Closed');
}

$('close-btn').addEventListener('click', () => (isDirty() ? closeDialog.showModal() : closeDocument()));
closeDialog.addEventListener('close', () => {
  const choice = closeDialog.returnValue;
  closeDialog.returnValue = '';
  if (choice === 'close') closeDocument();
});

window.addEventListener('beforeunload', (e) => {
  if (state.pages.length && isDirty()) e.preventDefault();
});

const formatSize = (n) => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.ceil(n / 1e3)} KB`);

// ---- keyboard -----------------------------------------------------------

const typing = (el) => el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);

document.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'z' && !typing(e.target)) {
    e.preventDefault();
    e.shiftKey ? redo() : undo();
    return;
  }
  if (mod && e.key.toLowerCase() === 'y' && !typing(e.target)) {
    e.preventDefault();
    redo();
    return;
  }
  if (typing(e.target) || mod || e.altKey) return;
  if ((e.key === 'Delete' || e.key === 'Backspace') && deleteSelectedAnn()) e.preventDefault();
  const step = e.shiftKey ? 10 : 1;
  const arrows = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
  if (arrows[e.key] && state.selAnn && nudgeSelectedAnn(...arrows[e.key])) e.preventDefault();
  if (e.key === 'Escape') setTool('select');
  const shortcuts = { v: 'select', t: 'text', h: 'highlight' };
  if (shortcuts[e.key]) setTool(shortcuts[e.key]);
});

$('undo-btn').addEventListener('click', undo);
$('redo-btn').addEventListener('click', redo);

// ---- render -------------------------------------------------------------

const announcer = Object.assign(document.createElement('div'), { className: 'visually-hidden' });
announcer.setAttribute('aria-live', 'polite');
document.body.append(announcer);
const announce = (msg) => {
  announcer.textContent = '';
  setTimeout(() => (announcer.textContent = msg), 100);
};

function render() {
  const has = state.pages.length > 0;
  $('export-btn').disabled = !has;
  $('close-btn').disabled = !has;
  $('undo-btn').disabled = !canUndo();
  $('redo-btn').disabled = !canRedo();
  document.querySelectorAll('[data-page-action]').forEach((b) => (b.disabled = !has));
  document.querySelectorAll('[data-tool]').forEach((b) => {
    const t = b.dataset.tool;
    b.disabled = !has;
    b.setAttribute('aria-pressed', String(state.tool === t || (state.tool === 'place' && (t === 'image' || t === 'signature'))));
  });
  renderThumbs();
  renderProps();
  renderEditor();
}

subscribe(render);
initEditor({ reportError });
initThumbs({ announce });
render();
