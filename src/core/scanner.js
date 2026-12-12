import { Deduper } from './dedupe.js';

/**
 * Continuous scan loop, independent of any UI. Feed it a <video> (or anything the detector
 * accepts) and listen for events:
 *   'frame'  {detections, width, height, ms, at}  — every processed frame (for overlays)
 *   'fresh'  {detections, at}                     — detections that passed the cooldown (for logging)
 *   'error'  {error}
 * Frames are processed back-to-back (never overlapping); `minIntervalMs` caps the rate to save
 * battery. When the detector is slow (WASM on big frames) the loop simply runs slower.
 */
export class ScanEngine extends EventTarget {
  constructor({ detector, cooldownMs = 1500, minIntervalMs = 66, clock = () => performance.now() } = {}) {
    super();
    this.detector = detector;
    this.deduper = new Deduper({ cooldownMs });
    this.minIntervalMs = minIntervalMs;
    this.clock = clock;
    this.running = false;
    this.source = null;
    this.timer = null;
    this.lastMs = 0;
  }

  setDetector(detector) { this.detector = detector; }
  setCooldown(ms) { this.deduper.setCooldown(ms); }

  start(source) {
    this.source = source;
    if (this.running) return;
    this.running = true;
    this.#schedule(0);
  }

  stop() {
    this.running = false;
    clearTimeout(this.timer);
    this.timer = null;
  }

  /** One-shot detection on a still (frozen frame / photo). Does not touch dedupe state. */
  async detectOnce(source) {
    if (!this.detector) return [];
    return this.detector.detect(source);
  }

  #schedule(delay) {
    this.timer = setTimeout(() => {
      // rAF aligns work with paints and auto-pauses in background tabs.
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => this.#tick());
      else this.#tick();
    }, delay);
  }

  async #tick() {
    if (!this.running) return;
    const t0 = this.clock();
    const src = this.source;
    const ready = src && this.detector && (src.readyState === undefined || src.readyState >= 2) && (src.videoWidth ?? src.width) > 0;
    if (ready) {
      try {
        const detections = await this.detector.detect(src);
        if (!this.running) return;
        const at = this.clock();
        this.lastMs = at - t0;
        const width = src.videoWidth ?? src.width;
        const height = src.videoHeight ?? src.height;
        const fresh = this.deduper.process(detections, at);
        this.dispatchEvent(new CustomEvent('frame', { detail: { detections, width, height, ms: this.lastMs, at } }));
        if (fresh.length) this.dispatchEvent(new CustomEvent('fresh', { detail: { detections: fresh, at } }));
      } catch (error) {
        this.dispatchEvent(new CustomEvent('error', { detail: { error } }));
      }
    }
    if (this.running) this.#schedule(Math.max(0, this.minIntervalMs - (this.clock() - t0)));
  }
}
