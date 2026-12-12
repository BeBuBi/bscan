import { codeKey } from './formats.js';

/**
 * Suppresses repeated logging of the same code across consecutive frames.
 *
 * Semantics: a code is reported as "fresh" the first time it is seen, and again only after it
 * has been OUT OF VIEW for at least `cooldownMs`. Holding a code in front of the camera never
 * re-logs it; short detection drop-outs (blur, glare) shorter than the cooldown are bridged.
 * Duplicate identical codes within one frame are reported once.
 */
export class Deduper {
  constructor({ cooldownMs = 1500 } = {}) {
    this.cooldownMs = cooldownMs;
    /** @type {Map<string, number>} key -> last time seen */
    this.lastSeen = new Map();
  }

  setCooldown(ms) {
    this.cooldownMs = Math.max(0, Number(ms) || 0);
  }

  /**
   * @param {Array<{format: string, value: string}>} detections
   * @param {number} now monotonic ms
   * @returns {Array} the subset of detections that should be logged
   */
  process(detections, now) {
    const fresh = [];
    const inFrame = new Set();
    for (const d of detections) {
      const k = codeKey(d.format, d.value);
      if (inFrame.has(k)) continue;
      inFrame.add(k);
      const last = this.lastSeen.get(k);
      if (last === undefined || now - last >= this.cooldownMs) fresh.push(d);
      this.lastSeen.set(k, now);
    }
    this.#prune(now);
    return fresh;
  }

  /** True while a code is inside its cooldown window (useful for overlay styling). */
  isCooling(format, value, now) {
    const last = this.lastSeen.get(codeKey(format, value));
    return last !== undefined && now - last < this.cooldownMs;
  }

  /** Forget a code so it can be logged immediately (e.g. after the user deletes it). */
  forget(format, value) {
    this.lastSeen.delete(codeKey(format, value));
  }

  reset() {
    this.lastSeen.clear();
  }

  #prune(now) {
    if (this.lastSeen.size < 256) return;
    for (const [k, t] of this.lastSeen) if (now - t > this.cooldownMs * 4) this.lastSeen.delete(k);
  }
}
