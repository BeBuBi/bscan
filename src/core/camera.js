/**
 * Camera lifecycle: permission, rear-camera selection, switching, torch, frame grabs.
 * Errors are normalised to CameraError with a stable `code` the UI can map to guidance.
 */
export class CameraError extends Error {
  /** @param {'insecure'|'unsupported'|'denied'|'notfound'|'busy'|'overconstrained'|'unknown'} code */
  constructor(code, message, cause) {
    super(message);
    this.name = 'CameraError';
    this.code = code;
    this.cause = cause;
  }
}

const REAR_RE = /back|rear|environment|trás|arrière|rück|後|背面/i;
const AUX_RE = /ultra|wide|tele|macro|depth|infrared|ir\b/i;

/** Pick the best rear camera from enumerateDevices() output (labels need permission). */
export function pickRearCamera(devices) {
  const rear = devices.filter((d) => REAR_RE.test(d.label));
  if (!rear.length) return null;
  // Prefer the main sensor over ultra-wide/telephoto (iOS & many Androids list several).
  return (rear.find((d) => !AUX_RE.test(d.label)) ?? rear[0]).deviceId;
}

export class CameraController extends EventTarget {
  constructor() {
    super();
    this.stream = null;
    this.track = null;
    this.video = null;
    this.torchOn = false;
  }

  static get supported() {
    return !!navigator.mediaDevices?.getUserMedia;
  }

  /** 'granted' | 'denied' | 'prompt' | 'unknown' — Permissions API is not universal (Firefox, old Safari). */
  static async permissionState() {
    try {
      const st = await navigator.permissions.query({ name: 'camera' });
      return st.state;
    } catch {
      return 'unknown';
    }
  }

  /**
   * @param {HTMLVideoElement} video
   * @param {{deviceId?: string|null}} opts
   */
  async start(video, { deviceId = null } = {}) {
    if (!globalThis.isSecureContext) throw new CameraError('insecure', 'Camera requires HTTPS (or localhost).');
    if (!CameraController.supported) throw new CameraError('unsupported', 'This browser has no camera API.');
    this.stop();
    const base = { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } };
    const attempts = deviceId
      ? [{ ...base, deviceId: { exact: deviceId } }, { ...base, facingMode: { ideal: 'environment' } }]
      : [{ ...base, facingMode: { ideal: 'environment' } }];
    let stream = null;
    let lastErr = null;
    for (const v of [...attempts, true]) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: v, audio: false });
        break;
      } catch (e) {
        lastErr = e;
        if (e.name === 'NotAllowedError' || e.name === 'SecurityError') break; // retrying won't help
      }
    }
    if (!stream) throw mapError(lastErr);

    this.stream = stream;
    this.track = stream.getVideoTracks()[0];
    this.torchOn = false;
    this.video = video;
    video.setAttribute('playsinline', ''); // iOS: don't go fullscreen
    video.muted = true;
    video.srcObject = stream;
    await video.play().catch(() => {});
    if (!video.videoWidth) await new Promise((r) => video.addEventListener('loadedmetadata', r, { once: true }));
    this.track.addEventListener('ended', () => this.dispatchEvent(new Event('ended')));

    // First run without a deviceId: labels are now visible, so hop to the main rear camera
    // if the browser picked a different one (common on multi-camera phones).
    if (!deviceId) {
      const preferred = pickRearCamera(await this.listCameras());
      if (preferred && preferred !== this.deviceId) {
        try { return await this.start(video, { deviceId: preferred }); } catch { /* keep current */ }
      }
    }
    return this.info();
  }

  stop() {
    this.stream?.getTracks().forEach((t) => t.stop());
    if (this.video) this.video.srcObject = null;
    this.stream = this.track = null;
    this.torchOn = false;
  }

  get active() {
    return this.track?.readyState === 'live';
  }

  get deviceId() {
    return this.track?.getSettings?.().deviceId ?? null;
  }

  get torchSupported() {
    try {
      return !!this.track?.getCapabilities?.().torch;
    } catch {
      return false;
    }
  }

  info() {
    const s = this.track?.getSettings?.() ?? {};
    return { deviceId: s.deviceId, width: s.width, height: s.height, label: this.track?.label, torch: this.torchSupported };
  }

  async listCameras() {
    try {
      return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    } catch {
      return [];
    }
  }

  async setTorch(on) {
    if (!this.torchSupported) return false;
    try {
      await this.track.applyConstraints({ advanced: [{ torch: !!on }] });
      this.torchOn = !!on;
    } catch {
      this.torchOn = false;
    }
    return this.torchOn;
  }

  /** Copy the current video frame at full resolution. */
  grabFrame() {
    const v = this.video;
    if (!v?.videoWidth) return null;
    const c = document.createElement('canvas');
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    c.getContext('2d').drawImage(v, 0, 0);
    return c;
  }
}

function mapError(e) {
  const name = e?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') return new CameraError('denied', 'Camera permission was denied.', e);
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return new CameraError('notfound', 'No camera found.', e);
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') return new CameraError('busy', 'Camera is in use by another app or failed to start.', e);
  if (name === 'OverconstrainedError') return new CameraError('overconstrained', 'Selected camera is unavailable.', e);
  return new CameraError('unknown', e?.message || 'Could not start camera.', e);
}
