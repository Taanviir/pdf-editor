export const FONTS = {
  sans: { css: 'Helvetica, Arial, "Liberation Sans", sans-serif', std: 'Helvetica' },
  serif: { css: '"Times New Roman", Times, "Liberation Serif", serif', std: 'TimesRoman' },
  mono: { css: '"Courier New", Courier, "Liberation Mono", monospace', std: 'Courier' },
};

export const LINE_HEIGHT = 1.2;

const ratios = {};

// Distance from the top of a CSS line box to its baseline, as a fraction of the font size.
// Export uses it so text lands where the on-screen preview put it.
export function baselineRatio(font) {
  if (ratios[font]) return ratios[font];
  const ctx = new OffscreenCanvas(1, 1).getContext('2d');
  ctx.font = `100px ${FONTS[font].css}`;
  const m = ctx.measureText('Hg');
  const ascent = m.fontBoundingBoxAscent / 100;
  const descent = m.fontBoundingBoxDescent / 100;
  return (ratios[font] = (LINE_HEIGHT - ascent - descent) / 2 + ascent);
}

export const isRtl = (text) => /[֐-ࣿיִ-﷿ﹰ-﻿]/.test(text);
