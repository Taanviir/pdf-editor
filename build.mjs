import { build } from 'esbuild';
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const result = await build({
  entryPoints: ['src/main.js'],
  bundle: true,
  format: 'iife',
  target: 'esnext',
  minify: true,
  write: false,
  legalComments: 'eof',
  logLevel: 'warning',
  logOverride: { 'unsupported-dynamic-import': 'silent' },
});

const js = result.outputFiles[0].text.replaceAll('</script', '<\\/script');
const css = await readFile('src/styles.css', 'utf8');
const html = (await readFile('src/index.html', 'utf8'))
  .replace('<!--STYLE-->', () => `<style>${css}</style>`)
  .replace('<!--SCRIPT-->', () => `<script>${js}</script>`);

await mkdir('dist', { recursive: true });
await writeFile('dist/pdf-editor.html', html);
console.log(`dist/pdf-editor.html  ${(html.length / 1e6).toFixed(1)} MB`);
