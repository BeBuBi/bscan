/* Classic worker: runs the ZXing-WASM BarcodeDetector polyfill off the UI thread.
 * Messages: {type:'init', script, wasm, formats} -> {formats}
 *           {type:'detect', bitmap: ImageBitmap} -> Detection[] (bitmap is closed after use)
 */
let detector = null;

function normalize(raw) {
  const points = (raw.cornerPoints || []).map((p) => ({ x: p.x, y: p.y }));
  const bb = raw.boundingBox;
  return { format: raw.format, value: raw.rawValue, points, box: { x: bb.x, y: bb.y, width: bb.width, height: bb.height } };
}

self.onmessage = async ({ data }) => {
  const { id } = data;
  try {
    if (data.type === 'init') {
      importScripts(data.script);
      const api = self.BarcodeDetectionAPI;
      api.prepareZXingModule({
        overrides: { locateFile: (path, prefix) => (path.endsWith('.wasm') ? data.wasm : prefix + path) },
        fireImmediately: false,
      });
      const supported = await api.BarcodeDetector.getSupportedFormats();
      const formats = data.formats.filter((f) => supported.includes(f));
      detector = new api.BarcodeDetector({ formats });
      await detector.detect(new ImageData(8, 8)); // warm-up: compile WASM now
      self.postMessage({ id, result: { formats } });
    } else if (data.type === 'detect') {
      const { bitmap } = data;
      try {
        const raw = await detector.detect(bitmap);
        self.postMessage({ id, result: raw.map(normalize) });
      } finally {
        bitmap.close?.();
      }
    }
  } catch (e) {
    self.postMessage({ id, error: (e && e.message) || String(e) });
  }
};
