const STORAGE_KEY = 'pdf-editor:last-signature';

export function initSignaturePad({ onUse }) {
  const dialog = document.getElementById('signature-dialog');
  const pad = document.getElementById('signature-pad');
  const ctx = pad.getContext('2d');
  let drawing = null;
  let blank = true;

  const clear = () => {
    ctx.clearRect(0, 0, pad.width, pad.height);
    blank = true;
  };

  const toPad = (e) => {
    const r = pad.getBoundingClientRect();
    return [((e.clientX - r.left) * pad.width) / r.width, ((e.clientY - r.top) * pad.height) / r.height];
  };

  pad.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    pad.setPointerCapture(e.pointerId);
    drawing = { id: e.pointerId, last: toPad(e) };
    blank = false;
  });
  pad.addEventListener('pointermove', (e) => {
    if (drawing?.id !== e.pointerId) return;
    const p = toPad(e);
    ctx.lineWidth = 3 + (e.pressure && e.pointerType === 'pen' ? e.pressure * 3 : 0);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#1a237e';
    ctx.beginPath();
    ctx.moveTo(...drawing.last);
    ctx.lineTo(...p);
    ctx.stroke();
    drawing.last = p;
  });
  const stop = () => (drawing = null);
  pad.addEventListener('pointerup', stop);
  pad.addEventListener('lostpointercapture', stop);

  document.getElementById('signature-clear').addEventListener('click', clear);

  dialog.addEventListener('close', () => {
    const used = dialog.returnValue === 'use';
    dialog.returnValue = '';
    if (!used || blank) return;
    const trimmed = trim(pad);
    if (!trimmed) return;
    const src = trimmed.toDataURL('image/png');
    localStorage.setItem(STORAGE_KEY, src);
    onUse(src, trimmed.height / trimmed.width);
  });

  return {
    open() {
      clear();
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const img = new Image();
        img.onload = () => {
          const s = Math.min(pad.width / img.width, pad.height / img.height, 1);
          ctx.drawImage(img, (pad.width - img.width * s) / 2, (pad.height - img.height * s) / 2, img.width * s, img.height * s);
          blank = false;
        };
        img.src = saved;
      }
      dialog.showModal();
    },
  };
}

// Crops the drawing to the area that has ink, so the placed image has no empty margin.
function trim(canvas) {
  const { width, height } = canvas;
  const data = canvas.getContext('2d').getImageData(0, 0, width, height).data;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  const pad = 4;
  minX = Math.max(0, minX - pad);
  minY = Math.max(0, minY - pad);
  const w = Math.min(width, maxX + pad) - minX;
  const h = Math.min(height, maxY + pad) - minY;
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  out.getContext('2d').drawImage(canvas, minX, minY, w, h, 0, 0, w, h);
  return out;
}
