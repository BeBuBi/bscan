# bscan — multi-barcode scanner PWA

Scan **many barcodes in one camera frame**: live AR boxes, batch logging with dedupe, freeze-and-pick, photo import, an editable session list and CSV/JSON export. Installable and works offline.

**Live app: https://bebubi.github.io/bscan/** — open it on your phone to use the camera, or install it to your home screen. It redeploys automatically from `main` through GitHub Pages; [`.github/workflows/pages.yml`](.github/workflows/pages.yml) publishes only the app files.

Formats it guarantees: **UPC-A, EAN-13, Code 128, QR, DataMatrix**. Also requested when available: EAN-8, UPC-E, Code 39/93, ITF, Codabar, PDF417, Aztec.

## Setup

Requires Node 18+ (dev server and tests only; the app itself has no build step).

```bash
npm install        # also copies the ZXing polyfill + .wasm into ./vendor (postinstall)
npm start          # http://localhost:8080
npm test           # unit tests (node:test, no browser)
npm run test:e2e   # headless Chrome + fake camera end-to-end checks (CHROME_PATH=… to override)
```

**On a phone:** browsers only allow the camera on `https://` or `localhost`. Use one of these:

- **Option A: local HTTPS.** Make a trusted certificate (e.g. `mkcert 192.168.1.20`), then:
  ```bash
  HOST=0.0.0.0 PORT=8443 TLS_CERT=./192.168.1.20.pem TLS_KEY=./192.168.1.20-key.pem npm start
  ```
- **Option B: tunnel.** Run any HTTPS tunnel to port 8080.
- **Option C: deploy.** Upload the folder as static files to any HTTPS host. Deploy these: `index.html styles.css manifest.webmanifest sw.js icons/ src/ vendor/` (the Pages workflow publishes exactly these).

To install it as an app, use "Add to Home Screen" (iOS) or "Install app" (Chrome/Edge).

## How to use

| | |
|---|---|
| **Live batch** | Every new code in view is logged automatically. Boxes are **green** when a code was just logged and **blue** while it is in view or cooling down. |
| **Freeze & pick** | The live preview draws boxes but logs nothing; boxes are **yellow**. Tap ◉ to freeze the frame, tap codes to select them, then press **Add**. |
| **Scan photos** (🖼) | Pick one or more images. Each opens in the same pick view, with **All / Add / Next**. This works with no camera at all. |
| **Session** | Each row shows the value, format, last-scanned time, scan count and source. You can change the quantity (−/+ or type it) and delete a row (with Undo). You can also clear everything (with confirm and Undo) and add codes manually. Manual entry checks the GS1 check digit and warns if it is wrong. |
| **Export** | CSV (UTF-8 BOM, protected against spreadsheet formula injection), JSON, or **Share** a CSV file where the Web Share API supports files. |
| **Settings** ⚙ | Duplicate cooldown (0.3–5 s, default 1.5 s), beep, vibration, and engine (Auto / Native / ZXing). |

**Dedupe rule:** a code is logged when first seen. It is logged again only after it has been **out of view for at least the cooldown**. Holding a code in view never re-logs it, and short gaps in detection (blur, glare) don't either. Logging the same code again adds 1 to the quantity of its existing row. Boxes keep drawing the whole time.

## Architecture

```
src/core/          ← no DOM rendering; unit-tested in Node
  detector.js      engine selection + one interface: detect(source) → [{format, value, points, box}]
  detector.worker.js  ZXing WASM running off the main thread
  scanner.js       ScanEngine: frame loop → 'frame' (for overlays) / 'fresh' (to log) events
  dedupe.js        cooldown logic (pure)
  camera.js        getUserMedia, rear-camera pick, switching, torch, error mapping, frame grab
  session.js       session list: merge, edit, undo, persistence (localStorage, falls back to memory)
  export.js        CSV / JSON serializers (pure)
  geometry.js      object-fit transforms, point-in-polygon, tap hit-testing (pure)
  formats.js       format names, GS1 check digit, EAN-13→UPC-A canonicalisation
  feedback.js      WebAudio beep + navigator.vibrate
  settings.js
src/ui/
  app.js           DOM wiring only: subscribes to core events, renders state
  overlay.js       canvas AR renderer (boxes + collision-aware labels)
sw.js              offline cache: network-first for app code, cache-first for the WASM
```

The UI never calls a decoder directly. It asks `ScanEngine` for events. You could swap the UI for React/Vue, or swap the detector for a commercial SDK, without touching the other side. A new detector only has to return the same `Detection` shape.

## Library / SDK choices and trade-offs

**Chosen:** the native [`BarcodeDetector`](https://developer.mozilla.org/docs/Web/API/BarcodeDetector) when it is complete, otherwise [`barcode-detector`](https://github.com/Sec-ant/barcode-detector). That is a spec-compatible polyfill built on **ZXing-C++ compiled to WebAssembly** (`zxing-wasm`). Both return *all* codes in a frame, with corner points.

| Option | Pros | Cons |
|---|---|---|
| **Native BarcodeDetector** | Free, fast, runs off-thread, no download | Only in Chromium on Android, macOS and ChromeOS. Not in iOS Safari, Firefox or Windows Chrome. Format support and quality depend on the OS (see limitations) |
| **ZXing-C++ WASM (chosen fallback)** | Decodes many codes per frame. Strong on 1D and DataMatrix. Same API as native. Apache-2.0. Works everywhere WASM does, including iOS | About 0.95 MB of WASM. Decoding is CPU-bound, so it runs in a Worker here |
| `@zxing/library` (JS port) | Pure JS | Unmaintained. Its multi-code reader only handles QR. Slower |
| `html5-qrcode` / `quagga2` | Easy drop-in UI | One code at a time, or 1D only. The UI is tightly coupled |
| Commercial SDKs (Scandit, Dynamsoft, Scanbot) | Best on damaged or tiny codes. Built-in MatrixScan/AR. Support contracts | Paid licence, closed source, larger bundles. Swap one in through `detector.js` if you need it |

**Auto engine rule:** use native only if it reports **every** required format. Otherwise use ZXing in a Worker. If there's no OffscreenCanvas in workers, run ZXing on the main thread. If neither works, show a banner and keep manual entry and export working.

The WASM is **vendored and served from the same origin**, with no CDN at runtime. That lets the service worker precache it for offline use and avoids third-party requests.

## Done check

### Verified

Automated, all passing: `npm test` runs **17/17** unit tests; `npm run test:e2e` runs **45/45** checks in headless Chrome 2026 on macOS with a fake camera. The fake camera streams a generated image containing one UPC-A, EAN-13, Code 128, QR and DataMatrix code.

- **Multi-code, one frame:** all 5 required formats decode simultaneously and are logged in live mode (ZXing worker; about 18–20 ms per 1280×720 frame).
- **Dedupe:** 5 s of continuous frames gives exactly one log per code (qty = 1). Unit tests cover the cooldown edges, in-frame duplicates and changing the cooldown at runtime.
- **Freeze mode:** the live preview doesn't log. A frozen frame finds 5 codes, and a real pointer tap on one adds **only** that code.
- **Photo batch:** importing 2 photos × 5 codes gives 5 rows with qty 2 each. Photos also work with no camera, and while the engine is still loading.
- **Session:** manual add (with GTIN warning), qty stepper and typed edit, persistence across reload, scan counts, delete + undo, clear with confirm, CSV content, JSON download.
- **PWA:** the service worker installs. An **offline reload** still loads the app and the WASM engine.
- **Edge cases:** no auto camera prompt on first run (an explainer is shown first); permission denied shows guidance and Retry; with no engine (WASM blocked, no native) a banner appears and manual entry still works; no page errors in any scenario.
- **Visual check:** screenshots of the live overlays, the freeze preview and the pick view. Labels avoid each other and the HUD.

### Not verified (needs real devices)

- **Torch:** the code uses `track.getCapabilities().torch` and the button only appears where it's supported, but I had no physical rear camera to test with.
- **Rear-camera auto-pick, camera switching, haptics and audio** on real Android and iOS devices.
- **Real-world codes:** decode rate on curved, glossy or blurry labels, and in low light.
- **iOS Safari**, the main path for the ZXing fallback, and its install flow.

### Limitations

- **Native macOS engine:** it doesn't list `upc_a`, and in testing it **missed a rectangular DataMatrix**. So *Auto* uses ZXing on macOS. Forcing *Native* there decoded 4 of 5 codes (reported as INFO in the e2e run).
- **UPC-A canonicalisation:** an EAN-13 starting with `0` is stored as a 12-digit **UPC-A**. Under GS1 these are the same symbol. This keeps keys the same across engines.
- **Identical labels in one frame** (two of the same product side by side) count once per sighting. Re-present the code, or edit the quantity.
- **Off-screen codes:** the live view uses `object-fit: cover`, so codes in the cropped edge of the sensor frame can still be detected and logged.
- **Excel and leading zeros:** CSV has no types, so Excel may strip leading zeros. Import the column as Text, or use the JSON export.
- **iOS:** no `navigator.vibrate` and no torch API in Safari. The PWA camera permission may be asked again after the app has been closed for a while.
- **Storage:** sessions live in `localStorage`, which holds about 5 MB, enough for tens of thousands of rows. If it's full, the app warns and keeps the session in memory.
- **Damaged codes:** ZXing on the main thread (old Safari without worker OffscreenCanvas) slows the UI on large frames. Very small or damaged codes are where commercial SDKs do noticeably better.
