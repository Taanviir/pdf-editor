import * as pdfjs from 'pdfjs-dist';
import * as pdfjsWorker from 'pdfjs-dist/build/pdf.worker.mjs';
import { PDFDocument } from 'pdf-lib';
import { uid } from './state.js';

// The app is a single file opened from disk, where a separate worker script can't load.
// pdf.js runs its worker code on the main thread when it finds it here.
globalThis.pdfjsWorker = pdfjsWorker;

export { pdfjs };

export const openPdf = (bytes) =>
  pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;

const isPdfBytes = (b) => b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46;

export async function loadFile(file) {
  let bytes = new Uint8Array(await file.arrayBuffer());
  let name = file.name.replace(/\.[^.]+$/, '');
  let encrypted = false;
  if (isPdfBytes(bytes)) {
    encrypted = (await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false })).isEncrypted;
  } else if (file.type.startsWith('image/')) {
    bytes = await imageToPdf(file);
  } else {
    throw new Error(`${file.name} isn't a PDF or an image`);
  }
  let pdf;
  try {
    pdf = await openPdf(bytes);
  } catch (e) {
    if (e?.name === 'PasswordException') throw new Error(`${file.name} needs a password, which this tool doesn't support`);
    throw e;
  }
  return { id: uid(), name, bytes, pdf, encrypted, fieldValues: {} };
}

const A4_LONG_SIDE = 842;

async function imageToPdf(file) {
  // createImageBitmap applies EXIF orientation, so phone photos come out upright.
  const bitmap = await createImageBitmap(file);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  canvas.getContext('2d').drawImage(bitmap, 0, 0);
  const png = file.type === 'image/png' || file.type === 'image/gif';
  const blob = await canvas.convertToBlob(png ? { type: 'image/png' } : { type: 'image/jpeg', quality: 0.92 });
  const data = new Uint8Array(await blob.arrayBuffer());

  const doc = await PDFDocument.create();
  const img = png ? await doc.embedPng(data) : await doc.embedJpg(data);
  const s = A4_LONG_SIDE / Math.max(img.width, img.height);
  const page = doc.addPage([img.width * s, img.height * s]);
  page.drawImage(img, { x: 0, y: 0, width: img.width * s, height: img.height * s });
  return doc.save();
}

let blank = null;

export async function blankSource() {
  if (blank) return blank;
  const doc = await PDFDocument.create();
  doc.addPage([595.28, 841.89]);
  const bytes = await doc.save();
  blank = { id: uid(), name: 'Blank', bytes, pdf: await openPdf(bytes), encrypted: false, fieldValues: {} };
  return blank;
}

export const forgetBlankSource = () => (blank = null);

export function pageViewport(pdfPage, extraRotation, scale) {
  return pdfPage.getViewport({ scale, rotation: (pdfPage.rotate + extraRotation) % 360 });
}

export async function renderToNewCanvas(pdfPage, viewport, annotationMode = pdfjs.AnnotationMode.ENABLE) {
  const dpr = window.devicePixelRatio || 1;
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(viewport.width * dpr);
  canvas.height = Math.floor(viewport.height * dpr);
  canvas.style.width = `${viewport.width}px`;
  canvas.style.height = `${viewport.height}px`;
  await pdfPage.render({
    canvas,
    viewport,
    annotationMode,
    transform: dpr === 1 ? undefined : [dpr, 0, 0, dpr, 0, 0],
  }).promise;
  return canvas;
}

export function download(data, filename, type) {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
