export const state = {
  sources: new Map(),
  pages: [],
  selected: new Set(),
  active: null,
  tool: 'select',
  selAnn: null,
  zoom: null,
  pendingImage: null,
};

export const uid = () => crypto.randomUUID();

const listeners = new Set();
export const subscribe = (fn) => listeners.add(fn);
export const notify = () => listeners.forEach((fn) => fn());

const undoStack = [];
let redoStack = [];
let edits = 0;
let savedAt = 0;

export const isDirty = () => edits !== savedAt;
export const markSaved = () => (savedAt = edits);

export function snapshot() {
  return structuredClone({
    pages: state.pages,
    fields: [...state.sources].map(([id, s]) => [id, s.fieldValues]),
  });
}

export function pushSnapshot(snap) {
  undoStack.push(snap);
  if (undoStack.length > 200) undoStack.shift();
  redoStack = [];
  edits++;
}

export function change(fn) {
  pushSnapshot(snapshot());
  fn();
  notify();
}

function restore(snap) {
  state.pages = snap.pages;
  for (const [id, values] of snap.fields) state.sources.get(id).fieldValues = values;
  const ids = new Set(state.pages.map((p) => p.id));
  state.selected = new Set([...state.selected].filter((id) => ids.has(id)));
  if (!ids.has(state.active)) state.active = state.pages[0]?.id ?? null;
  if (!state.selected.size && state.active) state.selected.add(state.active);
  state.selAnn = null;
}

export function undo() {
  if (!undoStack.length) return;
  redoStack.push(snapshot());
  restore(undoStack.pop());
  edits++;
  notify();
}

export function redo() {
  if (!redoStack.length) return;
  undoStack.push(snapshot());
  restore(redoStack.pop());
  edits++;
  notify();
}

export function resetDocument() {
  Object.assign(state, {
    sources: new Map(), pages: [], selected: new Set(), active: null,
    tool: 'select', selAnn: null, zoom: null, pendingImage: null,
  });
  undoStack.length = 0;
  redoStack = [];
  edits = savedAt = 0;
  notify();
}

export const canUndo = () => undoStack.length > 0;
export const canRedo = () => redoStack.length > 0;

export const activePage = () => state.pages.find((p) => p.id === state.active) ?? null;
