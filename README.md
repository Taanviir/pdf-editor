# PDF editor

Edit PDFs in your browser. It's one HTML file, it works offline, and your files never get uploaded.

![Filling in and signing an agreement](docs/editor.png)

## What you can do

- Merge, reorder, rotate and delete pages
- Add text, highlights, boxes, images and your signature
- Fill in forms
- Change existing text
- Save as a PDF, split it into several, or export pages as images

![Changing existing text](docs/edit-text.png)

![Export options](docs/export.png)

## Run it

```sh
npm install
npm run build
```

Then open `dist/pdf-editor.html` in your browser.

## Good to know

Changing existing text puts a white box over the old words and writes the new ones on top. The old text is still in the file, so don't use it to hide anything private.

Arabic, Chinese and emoji text gets saved as a picture. It looks right, but you can't select it.

## License

MIT
