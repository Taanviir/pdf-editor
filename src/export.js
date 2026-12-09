import {
  PDFDocument, StandardFonts, BlendMode, rgb, degrees, pushGraphicsState, popGraphicsState,
  PDFTextField, PDFCheckBox, PDFRadioGroup, PDFDropdown, PDFOptionList, PDFRef,
} from 'pdf-lib';
import { FONTS, LINE_HEIGHT, baselineRatio, isRtl } from './fonts.js';
import { openPdf, pdfjs } from './docs.js';

const hex = (h) => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);

export async function buildPdf(pages, sources) {
  const out = await PDFDocument.create();
  const warnings = [];
  const bySource = Map.groupBy(pages.map((p, i) => [p, i]), ([p]) => p.src);
  const copied = [];
  for (const [srcId, entries] of bySource) {
    const src = sources.get(srcId);
    const lib = await PDFDocument.load(src.bytes, { ignoreEncryption: true, updateMetadata: false });
    fillForm(lib, src, warnings);
    // Copies made in one copyPages call share their content streams, so drawing on one
    // duplicated page would show on the other. Each repeat of a page gets its own call.
    const seen = new Map();
    const rounds = Map.groupBy(entries, ([p]) => {
      const n = seen.get(p.index) ?? 0;
      seen.set(p.index, n + 1);
      return n;
    });
    for (const round of rounds.values()) {
      const result = await out.copyPages(lib, round.map(([p]) => p.index));
      round.forEach(([, i], k) => (copied[i] = result[k]));
    }
  }
  const fonts = {};
  for (const [i, p] of pages.entries()) {
    const page = out.addPage(copied[i]);
    page.setRotation(degrees((page.getRotation().angle + p.rotate) % 360));
    if (p.anns.length) await drawAnnotations(out, page, p.anns, fonts);
  }
  return { bytes: await out.save(), warnings };
}

function fillForm(lib, src, warnings) {
  const form = lib.getForm();
  if (!form.getFields().length) return;
  for (const [name, value] of Object.entries(src.fieldValues)) {
    try {
      const field = form.getField(name);
      if (field instanceof PDFTextField) field.setText(value);
      else if (field instanceof PDFCheckBox) value ? field.check() : field.uncheck();
      else if (field instanceof PDFRadioGroup) field.select(radioOption(field, value));
      else if (field instanceof PDFDropdown || field instanceof PDFOptionList) field.select(value);
    } catch (e) {
      warnings.push(`Couldn't fill “${name}” in ${src.name}: ${e.message}`);
    }
  }
  try {
    form.flatten();
    // pdf-lib deletes the widgets but can leave their refs in /Annots, which readers flag as broken.
    for (const page of lib.getPages()) {
      const annots = page.node.Annots();
      for (let i = (annots?.size() ?? 0) - 1; i >= 0; i--) {
        const ref = annots.get(i);
        if (ref instanceof PDFRef && !lib.context.lookup(ref)) annots.remove(i);
      }
    }
  } catch (e) {
    warnings.push(`Form fields in ${src.name} were filled but left editable: ${e.message}`);
  }
}

// pdf.js reports a radio button by its "on" appearance name; pdf-lib may list /Opt labels instead.
function radioOption(field, value) {
  const options = field.getOptions();
  if (options.includes(value)) return value;
  const k = field.acroField.getWidgets().findIndex((w) => w.getOnValue()?.decodeText() === value);
  return options[k] ?? value;
}

async function drawAnnotations(doc, page, anns, fonts) {
  // Some PDFs leave the graphics state changed at the end of their content.
  // Wrapping it in q/Q keeps our drawing in plain page coordinates.
  const ctx = doc.context;
  page.node.wrapContentStreams(
    ctx.register(ctx.contentStream([pushGraphicsState()])),
    ctx.register(ctx.contentStream([popGraphicsState()])),
  );
  for (const a of anns) {
    const rad = (a.rot * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    // (dx, dy) are points right of and below the annotation's top-left corner, as the user saw it.
    const at = (dx, dy) => ({ x: a.x + cos * dx + sin * dy, y: a.y + sin * dx - cos * dy });
    const rotate = degrees(a.rot);

    if (a.type === 'rect') {
      const box = { ...at(0, a.h), width: a.w, height: a.h, rotate };
      if (a.mode === 'outline') page.drawRectangle({ ...box, borderColor: hex(a.color), borderWidth: 2 });
      else if (a.mode === 'highlight') page.drawRectangle({ ...box, color: hex(a.color), opacity: 0.4, blendMode: BlendMode.Multiply });
      else page.drawRectangle({ ...box, color: hex(a.color) });
    } else if (a.type === 'image') {
      const img = a.src.startsWith('data:image/png') ? await doc.embedPng(a.src) : await doc.embedJpg(a.src);
      page.drawImage(img, { ...at(0, a.h), width: a.w, height: a.h, rotate });
    } else if (a.type === 'text') {
      const lines = a.text.split('\n');
      const font = (fonts[a.font] ??= await doc.embedFont(StandardFonts[FONTS[a.font].std]));
      if (lines.every((l) => canEncode(font, l)) && !isRtl(a.text)) {
        const base = baselineRatio(a.font) * a.size;
        lines.forEach((line, i) => {
          if (line) page.drawText(line, { ...at(0, i * a.size * LINE_HEIGHT + base), size: a.size, font, color: hex(a.color), rotate });
        });
      } else {
        // The 14 built-in PDF fonts only cover Western European characters.
        // Anything else (Arabic, CJK, emoji) is drawn by the browser and embedded as an image.
        const { png, w, h } = await rasterizeText(a);
        page.drawImage(await doc.embedPng(png), { ...at(0, h), width: w, height: h, rotate });
      }
    }
  }
}

function canEncode(font, text) {
  try {
    font.encodeText(text);
    return true;
  } catch {
    return false;
  }
}

const TEXT_RASTER_SCALE = 6;

async function rasterizeText(a) {
  const lines = a.text.split('\n');
  const S = TEXT_RASTER_SCALE;
  const cssFont = `${a.size * S}px ${FONTS[a.font].css}`;
  const measure = new OffscreenCanvas(1, 1).getContext('2d');
  measure.font = cssFont;
  const w = Math.max(1, ...lines.map((l) => measure.measureText(l).width)) / S;
  const h = lines.length * a.size * LINE_HEIGHT;
  const canvas = new OffscreenCanvas(Math.ceil(w * S), Math.ceil(h * S));
  const c = canvas.getContext('2d');
  c.font = cssFont;
  c.fillStyle = a.color;
  const rtl = isRtl(a.text);
  c.direction = rtl ? 'rtl' : 'ltr';
  c.textAlign = 'start';
  const base = baselineRatio(a.font) * a.size;
  lines.forEach((line, i) => c.fillText(line, rtl ? canvas.width : 0, (i * a.size * LINE_HEIGHT + base) * S));
  const png = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
  return { png, w, h };
}

export async function* pageImages(bytes, { dpi, type, quality }) {
  const doc = await openPdf(bytes);
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const vp = page.getViewport({ scale: dpi / 72 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(vp.width);
      canvas.height = Math.ceil(vp.height);
      await page.render({ canvas, viewport: vp, background: '#ffffff', annotationMode: pdfjs.AnnotationMode.ENABLE }).promise;
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, quality));
      const { width, height } = page.getViewport({ scale: 1 });
      yield { blob, width, height };
      page.cleanup();
    }
  } finally {
    await doc.loadingTask.destroy();
  }
}

export async function shrinkPdf(bytes, { dpi, quality }) {
  const out = await PDFDocument.create();
  for await (const { blob, width, height } of pageImages(bytes, { dpi, type: 'image/jpeg', quality })) {
    const img = await out.embedJpg(new Uint8Array(await blob.arrayBuffer()));
    out.addPage([width, height]).drawImage(img, { x: 0, y: 0, width, height });
  }
  return out.save();
}

export async function splitPdf(bytes, every) {
  const doc = await PDFDocument.load(bytes);
  const total = doc.getPageCount();
  const parts = [];
  for (let start = 0; start < total; start += every) {
    const part = await PDFDocument.create();
    const indices = Array.from({ length: Math.min(every, total - start) }, (_, k) => start + k);
    (await part.copyPages(doc, indices)).forEach((p) => part.addPage(p));
    parts.push({ bytes: await part.save(), from: start + 1, to: start + indices.length });
  }
  return parts;
}
