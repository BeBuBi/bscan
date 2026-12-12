/**
 * Audio + haptic feedback. Audio needs a user gesture to unlock on iOS/Chrome autoplay policy:
 * call unlock() from a click handler (e.g. "Start camera").
 */
export class Feedback {
  constructor({ sound = true, haptics = true } = {}) {
    this.sound = sound;
    this.haptics = haptics;
    this.ctx = null;
  }

  unlock() {
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) return;
    this.ctx ??= new AC();
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
  }

  /** @param {'new'|'repeat'|'error'} kind */
  notify(kind = 'new') {
    if (this.sound) this.#beep(kind);
    if (this.haptics && navigator.vibrate) {
      try { navigator.vibrate(kind === 'error' ? [60, 40, 60] : kind === 'repeat' ? 20 : 40); } catch { /* ignore */ }
    }
  }

  #beep(kind) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = kind === 'new' ? 1760 : kind === 'repeat' ? 1320 : 330;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.25, t + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + (kind === 'error' ? 0.25 : 0.09));
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.3);
  }
}
