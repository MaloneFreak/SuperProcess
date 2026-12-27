// Temporary: is there anything on the printed page, and does it look like lines of text?
import { readFileSync } from 'node:fs';
import { createCanvas } from '@napi-rs/canvas';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
const doc = await getDocument({ data: new Uint8Array(readFileSync(process.argv[2])) }).promise;
for (let n = 1; n <= doc.numPages; n++) {
  const page = await doc.getPage(n);
  const { fnArray } = await page.getOperatorList();
  const names = Object.fromEntries(Object.entries(OPS).map(([k, v]) => [v, k]));
  const count = {};
  for (const f of fnArray) count[names[f]] = (count[names[f]] ?? 0) + 1;
  console.log('INK operators', JSON.stringify(count));
  const viewport = page.getViewport({ scale: 2 });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: context, canvas, viewport }).promise;
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  const rows = [];
  let open = null;
  for (let y = 0; y < canvas.height; y++) {
    let left = -1, right = -1;
    for (let x = 0; x < canvas.width; x++) if (data[(y * canvas.width + x) * 4] < 160) { if (left < 0) left = x; right = x; }
    if (left >= 0) { open ??= { top: y, left, right }; open.left = Math.min(open.left, left); open.right = Math.max(open.right, right); open.bottom = y; }
    else if (open) { rows.push(open); open = null; }
  }
  console.log('INK page', canvas.width, canvas.height, 'lines', rows.length);
  for (const r of rows) console.log('INK line', r.top, '-', r.bottom, 'from', r.left, 'to', r.right);
}
