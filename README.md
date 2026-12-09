# PDF editor

A PDF editor in one HTML file. Open `dist/pdf-editor.html` in a browser. It works offline and never uploads your files.

## What it does

- Merge PDFs and images into one document, then reorder pages by dragging. You can also rotate, duplicate and delete pages, or insert blank ones.
- Add text, highlights, boxes, whiteout, images and a drawn signature. The tool remembers your last signature.
- Fill form fields right on the page. Export flattens them, so the values become ordinary page content.
- Replace existing text by clicking it with the Edit text tool.
- Export one PDF, a set of PDFs split every N pages, or one PNG or JPEG per page. "Shrink file size" turns each page into a JPEG.

Click Close when you're done. If you have changes you haven't exported, it asks first. The browser warns too if you reload or close the tab.

Shortcuts: `Ctrl+Z` undoes and `Ctrl+Shift+Z` redoes. `Delete` removes the selected item and the arrow keys nudge it, 10 px at a time with `Shift`. `Alt+↑` and `Alt+↓` on a page's drag handle move the page. `V`, `T` and `H` switch to Select, Add text and Highlight.

## Limits

**Edit text covers the old text. It does not remove it.** The original words stay in the file under a white box, and anyone can copy them out. Don't use it to redact.

Replacement text uses Helvetica, Times or Courier. It won't match bold, italics or a document's own fonts.

The built-in PDF fonts can't encode Arabic, CJK or emoji. Text in those scripts goes into the PDF as an image, so it looks right but you can't select it.

Shrinking makes text unselectable. If the shrunk file comes out larger, the export keeps the original.

Password-protected PDFs won't open. An encrypted PDF that opens without a password may export blank pages. Run `qpdf --decrypt in.pdf out.pdf` on it first.

## Build

```sh
npm install
npm run build   # writes dist/pdf-editor.html
```

The source lives in `src/`. `editor.js` has the page view and tools, `thumbs.js` the page list, `export.js` writes PDFs with pdf-lib, and `docs.js` loads and renders pages with pdf.js.
