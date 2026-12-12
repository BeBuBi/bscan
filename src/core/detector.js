import { ALL_FORMATS, REQUIRED_FORMATS, canonicalize } from './formats.js';

/**
 * Detector abstraction. Every engine exposes the same shape:
 *   { engine: 'native'|'wasm-worker'|'wasm', formats: string[], note?: string,
 *     detect(source): Promise<Detection[]>, dispose() }
 * Detection: { format, value, points: [{x,y}×4], box: {x,y,width,height} } in source pixels.
 *
 * Strategy ('auto'):
 *   1. Native BarcodeDetector if present AND it supports every REQUIRED format
 *      (Chrome/Edge on Android, ChromeOS, macOS; uses the OS barcode stack — fast, off-thread).
 *   2. ZXing-C++ WASM polyfill in a Web Worker (keeps the UI thread free).
 *   3. ZXing WASM on the main thread (no OffscreenCanvas in workers, e.g. older Safari).
 *   Throws DetectorUnavailableError if nothing works; the UI then offers manual entry only.
 */

const VENDOR_SCRIPT = new URL('../../vendor/barcode-detector.iife.js', import.meta.url).href;
const VENDOR_WASM = new URL('../../vendor/zxing_reader.wasm', import.meta.url).href;

export class DetectorUnavailableError extends Error {
  constructor(message, cause) {
    super(message);
    this.name = 'DetectorUnavailableError';
    this.cause = cause;
  }
}

export function normalize(raw) {
  const points = (raw.cornerPoints ?? []).map((p) => ({ x: p.x, y: p.y }));
  const bb = raw.boundingBox;
  const box = bb ? { x: bb.x, y: bb.y, width: bb.width, height: bb.height } : boundsFromPoints(points);
  return canonicalize({ format: raw.format, value: raw.rawValue, points: points.length === 4 ? points : boxToPoints(box), box });
}

function boundsFromPoints(pts) {
  if (!pts.length) return { x: 0, y: 0, width: 0, height: 0 };
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}
const boxToPoints = (b) => [
  { x: b.x, y: b.y }, { x: b.x + b.width, y: b.y }, { x: b.x + b.width, y: b.y + b.height }, { x: b.x, y: b.y + b.height },
];

/** Does this browser have a native detector that covers our required formats? */
export async function probeNative() {
  if (typeof globalThis.BarcodeDetector !== 'function') return { available: false, supported: [], missing: REQUIRED_FORMATS };
  try {
    const supported = await globalThis.BarcodeDetector.getSupportedFormats();
    // Deliberately strict: an engine that doesn't list every required format is treated as
    // incomplete (e.g. macOS/Apple Vision lacks upc_a and, in testing, missed rectangular
    // DataMatrix), so 'auto' prefers ZXing there. 'native' can still be forced in settings.
    const missing = REQUIRED_FORMATS.filter((f) => !supported.includes(f));
    return { available: supported.length > 0, supported, missing };
  } catch {
    return { available: false, supported: [], missing: REQUIRED_FORMATS };
  }
}

/**
 * @param {{prefer?: 'auto'|'native'|'wasm', formats?: string[]}} opts
 */
export async function createDetector({ prefer = 'auto', formats = ALL_FORMATS } = {}) {
  const notes = [];

  if (prefer !== 'wasm') {
    const probe = await probeNative();
    if (probe.available && (probe.missing.length === 0 || prefer === 'native')) {
      const use = formats.filter((f) => probe.supported.includes(f));
      const det = new globalThis.BarcodeDetector({ formats: use });
      const note = probe.missing.length ? `Native engine lacks: ${probe.missing.join(', ')}` : undefined;
      return {
        engine: 'native',
        formats: use,
        note,
        async detect(source) { return (await det.detect(source)).map(normalize); },
        dispose() {},
      };
    }
    if (probe.available) notes.push(`Native detector lacks ${probe.missing.join(', ')}; using WASM`);
    else notes.push('No native BarcodeDetector; using WASM');
  }

  if (canUseWorker()) {
    try {
      const d = await createWorkerDetector(formats);
      d.note = notes.join('. ') || undefined;
      return d;
    } catch (e) {
      notes.push(`Worker failed (${e.message}); using main thread`);
    }
  }

  try {
    const d = await createMainThreadWasmDetector(formats);
    d.note = notes.join('. ') || undefined;
    return d;
  } catch (e) {
    throw new DetectorUnavailableError('No barcode engine could be started (WebAssembly unavailable or blocked).', e);
  }
}

function canUseWorker() {
  return typeof Worker === 'function' && typeof createImageBitmap === 'function' && typeof OffscreenCanvas === 'function';
}

async function createWorkerDetector(formats) {
  const worker = new Worker(new URL('./detector.worker.js', import.meta.url));
  let seq = 0;
  const pending = new Map();
  let broken = null;

  worker.onmessage = ({ data }) => {
    const p = pending.get(data.id);
    if (!p) return;
    pending.delete(data.id);
    data.error ? p.reject(new Error(data.error)) : p.resolve(data.result);
  };
  worker.onerror = (ev) => {
    broken = new Error(ev.message || 'worker error');
    for (const p of pending.values()) p.reject(broken);
    pending.clear();
  };

  const call = (msg, transfer = [], timeoutMs = 20000) =>
    new Promise((resolve, reject) => {
      if (broken) return reject(broken);
      const id = ++seq;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('worker timeout')); }, timeoutMs);
      pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      worker.postMessage({ ...msg, id }, transfer);
    });

  try {
    const { formats: use } = await call({ type: 'init', script: VENDOR_SCRIPT, wasm: VENDOR_WASM, formats });
    return {
      engine: 'wasm-worker',
      formats: use,
      async detect(source) {
        const bitmap = await toBitmap(source);
        return (await call({ type: 'detect', bitmap }, [bitmap])).map(canonicalize);
      },
      dispose() { worker.terminate(); },
    };
  } catch (e) {
    worker.terminate();
    throw e;
  }
}

// A fresh bitmap per call: it is transferred (and closed) by the worker, so the caller's
// source (video, canvas, or its own ImageBitmap) stays usable.
const toBitmap = (source) => createImageBitmap(source);

let scriptPromise = null;
function loadPolyfillScript() {
  if (globalThis.BarcodeDetectionAPI) return Promise.resolve(globalThis.BarcodeDetectionAPI);
  scriptPromise ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = VENDOR_SCRIPT;
    s.onload = () => (globalThis.BarcodeDetectionAPI ? resolve(globalThis.BarcodeDetectionAPI) : reject(new Error('polyfill missing')));
    s.onerror = () => { scriptPromise = null; reject(new Error('failed to load polyfill')); };
    document.head.appendChild(s);
  });
  return scriptPromise;
}

async function createMainThreadWasmDetector(formats) {
  if (typeof WebAssembly !== 'object') throw new Error('WebAssembly unsupported');
  const api = await loadPolyfillScript();
  api.prepareZXingModule({
    overrides: { locateFile: (path, prefix) => (path.endsWith('.wasm') ? VENDOR_WASM : prefix + path) },
    fireImmediately: false,
  });
  const supported = await api.BarcodeDetector.getSupportedFormats();
  const use = formats.filter((f) => supported.includes(f));
  const det = new api.BarcodeDetector({ formats: use });
  // Warm up: forces WASM download/compile now instead of on the first camera frame.
  const warm = document.createElement('canvas');
  warm.width = warm.height = 8;
  await det.detect(warm);
  return {
    engine: 'wasm',
    formats: use,
    async detect(source) { return (await det.detect(source)).map(normalize); },
    dispose() {},
  };
}
