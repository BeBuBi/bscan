// Copies the ZXing-WASM BarcodeDetector polyfill (IIFE build) and its .wasm into ./vendor
// so the app works offline and never fetches code from a CDN at runtime.
import { copyFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const nm = join(root, 'node_modules');
// zxing-wasm may be hoisted or nested under barcode-detector.
const zxCandidates = [join(nm, 'zxing-wasm'), join(nm, 'barcode-detector/node_modules/zxing-wasm')];
const zxDir = zxCandidates.find((d) => existsSync(d));

const out = join(root, 'vendor');
mkdirSync(out, { recursive: true });
const files = [
  [join(nm, 'barcode-detector/dist/iife/ponyfill.js'), join(out, 'barcode-detector.iife.js')],
  [join(zxDir ?? '', 'dist/reader/zxing_reader.wasm'), join(out, 'zxing_reader.wasm')],
];
for (const [src, dst] of files) {
  if (!existsSync(src)) throw new Error(`Missing ${src} — run "npm install" first`);
  copyFileSync(src, dst);
  console.log('vendored', dst.slice(root.length + 1));
}
