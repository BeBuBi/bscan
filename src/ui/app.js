// UI wiring. All scanning/camera/session logic lives in ../core; this file only maps
// state to DOM and DOM events to core calls.
import { CameraController, CameraError } from '../core/camera.js';
import { createDetector } from '../core/detector.js';
import { ScanEngine } from '../core/scanner.js';
import { SessionStore } from '../core/session.js';
import { Feedback } from '../core/feedback.js';
import { loadSettings, saveSettings } from '../core/settings.js';
import { toCSV, toJSON, exportFilename } from '../core/export.js';
import { ALL_FORMATS, codeKey, formatLabel, validateGtin } from '../core/formats.js';
import { hitTest, toSource } from '../core/geometry.js';
import { OverlayRenderer, COLORS } from './overlay.js';

const $ = (sel) => document.querySelector(sel);
const el = {
  viewer: $('#viewer'),
  video: $('#video'),
  overlay: $('#overlay'),
  review: $('#review'),
  panel: $('#cam-panel'),
  panelTitle: $('#cam-panel-title'),
  panelMsg: $('#cam-panel-msg'),
  btnStart: $('#btn-start'),
  btnPanelPhoto: $('#btn-panel-photo'),
  hudTop: $('#hud-top'),
  hudBottom: $('#hud-bottom'),
  modeLive: $('#mode-live'),
  modeFreeze: $('#mode-freeze'),
  hint: $('#hint'),
  btnTorch: $('#btn-torch'),
  cameraSelect: $('#camera-select'),
  btnShutter: $('#btn-shutter'),
  btnPhoto: $('#btn-photo'),
  btnPause: $('#btn-pause'),
  fileInput: $('#file-input'),
  reviewBar: $('#review-bar'),
  reviewMsg: $('#review-msg'),
  btnReviewAll: $('#btn-review-all'),
  btnReviewAdd: $('#btn-review-add'),
  btnReviewClose: $('#btn-review-close'),
  badge: $('#engine-badge'),
  banner: $('#banner'),
  stats: $('#session-stats'),
  list: $('#list'),
  empty: $('#empty'),
  btnAdd: $('#btn-add'),
  btnCsv: $('#btn-csv'),
  btnJson: $('#btn-json'),
  btnShare: $('#btn-share'),
  btnClear: $('#btn-clear'),
  dlgAdd: $('#dlg-add'),
  formAdd: $('#form-add'),
  addValue: $('#add-value'),
  addFormat: $('#add-format'),
  addQty: $('#add-qty'),
  addWarn: $('#add-warn'),
  btnSettings: $('#btn-settings'),
  dlgSettings: $('#dlg-settings'),
  setCooldown: $('#set-cooldown'),
  setCooldownOut: $('#set-cooldown-out'),
  setSound: $('#set-sound'),
  setHaptics: $('#set-haptics'),
  setEngine: $('#set-engine'),
  engineInfo: $('#engine-info'),
  toast: $('#toast'),
};

// ---------------------------------------------------------------- state
const settings = loadSettings();
const session = new SessionStore();
const feedback = new Feedback({ sound: settings.sound, haptics: settings.haptics });
const camera = new CameraController();
const engine = new ScanEngine({ cooldownMs: settings.cooldownMs });
const overlay = new OverlayRenderer(el.overlay);
const reviewRenderer = new OverlayRenderer(el.review);

const state = {
  mode: settings.mode === 'freeze' ? 'freeze' : 'live',
  detector: null,
  /** resolves when the current initDetector() attempt has finished (success or not) */
  detectorReady: Promise.resolve(),
  paused: false,
  /** key -> {det, seenAt} — last known position of each code, for smooth overlays */
  tracks: new Map(),
  frameSize: { w: 0, h: 0 },
  /** key -> timestamp until which the code is highlighted as "just logged" */
  flashUntil: new Map(),
  drawing: false,
  resumeOnVisible: false,
  /** Freeze/photo review: {image, w, h, kind, detections, selected:Set, transform, queue:File[], index, total} */
  review: null,
};

const TRACK_TTL = 450; // ms an overlay lingers after the code was last detected

// ---------------------------------------------------------------- detector
const ENGINE_LABELS = { native: 'Native', 'wasm-worker': 'ZXing WASM (worker)', wasm: 'ZXing WASM' };

function initDetector() {
  state.detectorReady = loadDetector();
  return state.detectorReady;
}

async function loadDetector() {
  setBadge('Loading engine…');
  state.detector?.dispose();
  state.detector = null;
  engine.setDetector(null);
  try {
    const d = await createDetector({ prefer: settings.engine });
    state.detector = d;
    engine.setDetector(d);
    setBadge(ENGINE_LABELS[d.engine] ?? d.engine);
    el.banner.hidden = true;
    el.engineInfo.textContent = `${ENGINE_LABELS[d.engine]} · ${d.formats.length} formats: ${d.formats.map(formatLabel).join(', ')}${d.note ? `\n${d.note}` : ''}`;
  } catch (e) {
    console.error(e);
    setBadge('No engine', true);
    el.banner.hidden = false;
    el.banner.textContent = 'Barcode detection is not available in this browser. You can still add codes manually and export them.';
    el.engineInfo.textContent = String(e.message || e);
  }
}

function setBadge(text, bad = false) {
  el.badge.textContent = text;
  el.badge.classList.toggle('bad', bad);
}

// ---------------------------------------------------------------- camera
const CAMERA_HELP = {
  insecure: ['HTTPS required', 'Open this app over https:// (or http://localhost). Browsers block cameras on insecure pages.'],
  unsupported: ['No camera API', 'This browser cannot access cameras. Use "Scan photos" to decode images instead.'],
  denied: ['Camera blocked', 'Allow camera access in your browser\'s site settings (lock icon in the address bar), then tap Retry. On iOS: Settings → Safari → Camera.'],
  notfound: ['No camera found', 'Connect a camera, or use "Scan photos" to decode images.'],
  busy: ['Camera busy', 'Another app or tab is using the camera. Close it and tap Retry.'],
  overconstrained: ['Camera unavailable', 'The selected camera is unavailable. Tap Retry to use the default rear camera.'],
  unknown: ['Camera error', 'Could not start the camera. Tap Retry.'],
  ended: ['Camera stopped', 'The camera was disconnected or access was revoked.'],
};

function showPanel(title, msg, { startLabel = 'Start camera', showStart = true } = {}) {
  el.panel.hidden = false;
  el.panelTitle.textContent = title;
  el.panelMsg.textContent = msg;
  el.btnStart.textContent = startLabel;
  el.btnStart.hidden = !showStart;
  el.hudBottom.classList.add('no-camera');
}

function hidePanel() {
  el.panel.hidden = true;
  el.hudBottom.classList.remove('no-camera');
}

let starting = false;
async function startCamera() {
  if (starting) return;
  starting = true;
  feedback.unlock();
  showPanel('Starting camera…', 'Waiting for permission.', { showStart: false });
  try {
    await camera.start(el.video, { deviceId: settings.deviceId });
    hidePanel();
    await refreshCameraControls();
    if (!state.review) resumeScanning();
  } catch (e) {
    const code = e instanceof CameraError ? e.code : 'unknown';
    if (code === 'overconstrained') {
      settings.deviceId = null;
      saveSettings(settings);
    }
    const [title, msg] = CAMERA_HELP[code];
    showPanel(title, msg, { startLabel: 'Retry', showStart: code !== 'unsupported' && code !== 'insecure' });
  } finally {
    starting = false;
  }
}

function stopCamera() {
  engine.stop();
  camera.stop();
  state.tracks.clear();
  stopDrawLoop();
  overlay.clear();
}

camera.addEventListener('ended', () => {
  stopCamera();
  const [title, msg] = CAMERA_HELP.ended;
  showPanel(title, msg, { startLabel: 'Restart camera' });
});

async function refreshCameraControls() {
  el.btnTorch.hidden = !camera.torchSupported;
  el.btnTorch.setAttribute('aria-pressed', String(camera.torchOn));
  const cams = await camera.listCameras();
  el.cameraSelect.replaceChildren(
    ...cams.map((c, i) => new Option(c.label || `Camera ${i + 1}`, c.deviceId, false, c.deviceId === camera.deviceId)),
  );
  el.cameraSelect.hidden = cams.length < 2;
}

el.btnStart.addEventListener('click', startCamera);
el.btnTorch.addEventListener('click', async () => {
  const on = await camera.setTorch(!camera.torchOn);
  el.btnTorch.setAttribute('aria-pressed', String(on));
});
el.cameraSelect.addEventListener('change', async () => {
  settings.deviceId = el.cameraSelect.value;
  saveSettings(settings);
  stopCamera();
  await startCamera();
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (camera.active) {
      state.resumeOnVisible = true;
      stopCamera();
    }
  } else if (state.resumeOnVisible) {
    state.resumeOnVisible = false;
    if (!state.review) startCamera();
  }
});

// ---------------------------------------------------------------- live scanning
function resumeScanning() {
  if (!camera.active) return;
  if (!state.paused) engine.start(el.video);
  startDrawLoop();
  updateHud();
}

engine.addEventListener('frame', ({ detail }) => {
  state.frameSize = { w: detail.width, h: detail.height };
  for (const det of detail.detections) state.tracks.set(codeKey(det.format, det.value), { det, seenAt: detail.at });
  if (state.detector && detail.ms) el.badge.dataset.ms = `${Math.round(detail.ms)} ms`;
});

engine.addEventListener('fresh', ({ detail }) => {
  if (state.mode !== 'live') return; // freeze mode: preview only, user picks from a snapshot
  let anyNew = false;
  for (const det of detail.detections) {
    const { item, isNew } = session.add({ value: det.value, format: det.format, source: 'live' });
    anyNew ||= isNew;
    state.flashUntil.set(codeKey(det.format, det.value), detail.at + 900);
    flashRow(item.id);
  }
  feedback.notify(anyNew ? 'new' : 'repeat');
});

engine.addEventListener('error', ({ detail }) => console.warn('detect failed', detail.error));

function startDrawLoop() {
  if (state.drawing) return;
  state.drawing = true;
  const loop = () => {
    if (!state.drawing) return;
    drawLive();
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

function stopDrawLoop() {
  state.drawing = false;
}

function drawLive() {
  const now = performance.now();
  const items = [];
  for (const [key, tr] of state.tracks) {
    const age = now - tr.seenAt;
    if (age > TRACK_TTL) {
      state.tracks.delete(key);
      continue;
    }
    const color =
      state.mode === 'freeze' ? COLORS.preview : (state.flashUntil.get(key) ?? 0) > now ? COLORS.new : COLORS.logged;
    items.push({ det: tr.det, color, alpha: age < 150 ? 1 : 1 - (age - 150) / (TRACK_TTL - 150) });
  }
  const w = el.video.videoWidth || state.frameSize.w;
  const h = el.video.videoHeight || state.frameSize.h;
  overlay.draw(items, w, h, 'cover', { insets: { top: el.hudTop.offsetHeight, bottom: el.hudBottom.offsetHeight } });
  const n = items.length;
  el.hint.textContent = state.paused
    ? 'Scanning paused'
    : `${n} code${n === 1 ? '' : 's'} in view · ${state.mode === 'live' ? 'auto-logging' : 'tap ◉ to freeze & pick'}`;
}

// ---------------------------------------------------------------- modes / HUD
function setMode(mode) {
  state.mode = mode;
  settings.mode = mode;
  saveSettings(settings);
  updateHud();
}

function updateHud() {
  el.modeLive.setAttribute('aria-pressed', String(state.mode === 'live'));
  el.modeFreeze.setAttribute('aria-pressed', String(state.mode === 'freeze'));
  el.btnPause.setAttribute('aria-pressed', String(state.paused));
  el.btnPause.title = el.btnPause.ariaLabel = state.paused ? 'Resume scanning' : 'Pause scanning';
  el.viewer.dataset.mode = state.mode;
}

el.modeLive.addEventListener('click', () => setMode('live'));
el.modeFreeze.addEventListener('click', () => setMode('freeze'));
el.btnPause.addEventListener('click', () => {
  state.paused = !state.paused;
  if (state.paused) engine.stop();
  else if (camera.active && !state.review) engine.start(el.video);
  updateHud();
});

// ---------------------------------------------------------------- freeze / photo review
el.btnShutter.addEventListener('click', () => {
  feedback.unlock();
  const frame = camera.grabFrame();
  if (!frame) return toast('Camera is not running');
  openReview({ image: frame, kind: 'snapshot' });
});

el.btnPhoto.addEventListener('click', () => el.fileInput.click());
el.btnPanelPhoto.addEventListener('click', () => el.fileInput.click());
el.fileInput.addEventListener('change', () => {
  const files = [...el.fileInput.files];
  el.fileInput.value = '';
  if (files.length) reviewPhotos(files);
});

async function reviewPhotos(files, index = 0) {
  try {
    const image = await loadImage(files[index]);
    await openReview({ image, kind: 'photo', queue: files, index });
  } catch (e) {
    toast(`Could not open ${files[index].name}`);
    if (index + 1 < files.length) reviewPhotos(files, index + 1);
    else closeReview();
  }
}

/** Decode an image file (EXIF orientation applied by the browser) into a canvas, capped at 3000px. */
async function loadImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    const MAX = 3000;
    const s = Math.min(1, MAX / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * s);
    c.height = Math.round(img.naturalHeight * s);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function openReview({ image, kind, queue = null, index = 0 }) {
  engine.stop();
  stopDrawLoop();
  overlay.clear();
  state.review = { image, w: image.width, h: image.height, kind, detections: [], selected: new Set(), transform: null, queue, index, busy: true };
  el.viewer.classList.add('reviewing');
  el.review.hidden = false;
  el.reviewBar.hidden = false;
  renderReview();
  await state.detectorReady; // a photo may be opened while the engine is still loading
  if (state.review?.image !== image) return;
  if (!state.detector) {
    state.review.busy = false;
    renderReview('No detection engine available.');
    return;
  }
  try {
    const dets = await engine.detectOnce(image);
    if (state.review?.image !== image) return; // closed meanwhile
    state.review.detections = dets;
  } catch (e) {
    console.error(e);
  }
  state.review.busy = false;
  renderReview();
}

function renderReview(errorMsg) {
  const r = state.review;
  if (!r) return;
  const items = r.detections.map((det, i) => {
    const sel = r.selected.has(i);
    const inList = !!session.find(det.format, det.value);
    return { det, color: sel ? COLORS.selected : COLORS.unselected, fill: sel, badge: sel ? '✓' : inList ? '•' : '' };
  });
  r.transform = reviewRenderer.draw(items, r.w, r.h, 'contain', { background: r.image, insets: { bottom: el.reviewBar.offsetHeight } });
  const n = r.detections.length;
  const prefix = r.queue?.length > 1 ? `Photo ${r.index + 1}/${r.queue.length} · ` : '';
  el.reviewMsg.textContent =
    errorMsg ?? (r.busy ? `${prefix}Detecting…` : n ? `${prefix}${n} found · ${r.selected.size} selected — tap codes to pick` : `${prefix}No codes found`);
  el.btnReviewAll.disabled = !n;
  el.btnReviewAll.textContent = n && r.selected.size === n ? 'None' : 'All';
  el.btnReviewAdd.disabled = !r.selected.size;
  el.btnReviewAdd.textContent = `Add ${r.selected.size || ''}`.trim();
  el.btnReviewClose.textContent = r.queue && r.index + 1 < r.queue.length ? 'Next' : 'Done';
}

el.review.addEventListener('pointerdown', (ev) => {
  const r = state.review;
  if (!r?.transform || r.busy) return;
  const rect = el.review.getBoundingClientRect();
  const pt = toSource({ x: ev.clientX - rect.left, y: ev.clientY - rect.top }, r.transform);
  const i = hitTest(pt, r.detections, 18 / r.transform.scale); // ~18 CSS px tolerance
  if (i < 0) return;
  r.selected.has(i) ? r.selected.delete(i) : r.selected.add(i);
  feedback.notify('repeat');
  renderReview();
});

el.btnReviewAll.addEventListener('click', () => {
  const r = state.review;
  if (!r) return;
  r.selected = r.selected.size === r.detections.length ? new Set() : new Set(r.detections.keys());
  renderReview();
});

el.btnReviewAdd.addEventListener('click', () => {
  const r = state.review;
  if (!r?.selected.size) return;
  let added = 0;
  for (const i of r.selected) {
    const det = r.detections[i];
    const { item, isNew } = session.add({ value: det.value, format: det.format, source: r.kind });
    added += isNew ? 1 : 0;
    flashRow(item.id);
  }
  feedback.notify('new');
  toast(`Logged ${r.selected.size} code${r.selected.size === 1 ? '' : 's'}${added < r.selected.size ? ` (${r.selected.size - added} already listed, qty +1)` : ''}`);
  r.selected.clear();
  advanceReview();
});

el.btnReviewClose.addEventListener('click', advanceReview);

function advanceReview() {
  const r = state.review;
  if (r?.queue && r.index + 1 < r.queue.length) return reviewPhotos(r.queue, r.index + 1);
  closeReview();
}

function closeReview() {
  state.review = null;
  el.viewer.classList.remove('reviewing');
  el.review.hidden = true;
  el.reviewBar.hidden = true;
  if (camera.active) resumeScanning();
}

// ---------------------------------------------------------------- session list
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const dateTimeFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
function formatTime(iso) {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString() ? timeFmt.format(d) : dateTimeFmt.format(d);
}

const rowTemplate = $('#row-template');

function renderSession() {
  const items = session.items;
  el.stats.textContent = `${items.length} code${items.length === 1 ? '' : 's'} · ${session.totalQty} unit${session.totalQty === 1 ? '' : 's'}`;
  el.empty.hidden = items.length > 0;
  for (const b of [el.btnCsv, el.btnJson, el.btnShare, el.btnClear]) b.disabled = !items.length;
  const active = document.activeElement;
  const focusId = active?.closest?.('.row')?.dataset.id;
  const rows = items.map((it) => {
    const row = rowTemplate.content.firstElementChild.cloneNode(true);
    row.dataset.id = it.id;
    row.querySelector('.value').textContent = it.value;
    row.querySelector('.chip').textContent = formatLabel(it.format);
    const time = row.querySelector('time');
    time.dateTime = it.lastScanned;
    time.textContent = formatTime(it.lastScanned);
    time.title = `First: ${new Date(it.firstScanned).toLocaleString()}\nLast: ${new Date(it.lastScanned).toLocaleString()}`;
    row.querySelector('.extra').textContent = `${it.scans > 1 ? `${it.scans} scans · ` : ''}${it.source}`;
    const qty = row.querySelector('.qty-input');
    qty.value = it.qty;
    qty.setAttribute('aria-label', `Quantity for ${it.value}`);
    return row;
  });
  el.list.replaceChildren(...rows);
  if (focusId && active.classList.contains('qty-input')) {
    el.list.querySelector(`.row[data-id="${CSS.escape(focusId)}"] .qty-input`)?.focus();
  }
  if (session.persistError) toast('Storage full — session kept in memory only');
}

function flashRow(id) {
  requestAnimationFrame(() => {
    const row = el.list.querySelector(`.row[data-id="${CSS.escape(id)}"]`);
    if (!row) return;
    row.classList.remove('flash');
    void row.offsetWidth; // restart animation
    row.classList.add('flash');
  });
}

session.addEventListener('change', renderSession);

el.list.addEventListener('click', (ev) => {
  const row = ev.target.closest('.row');
  if (!row) return;
  const id = row.dataset.id;
  const item = session.items.find((it) => it.id === id);
  if (!item) return;
  if (ev.target.closest('.qty-dec')) session.update(id, { qty: Math.max(0, item.qty - 1) });
  else if (ev.target.closest('.qty-inc')) session.update(id, { qty: item.qty + 1 });
  else if (ev.target.closest('.del')) {
    const removed = session.remove(id);
    toast(`Deleted ${truncate(item.value, 24)}`, { action: 'Undo', onAction: () => session.restore(removed.item, removed.index) });
  }
});

el.list.addEventListener('change', (ev) => {
  if (!ev.target.classList.contains('qty-input')) return;
  session.update(ev.target.closest('.row').dataset.id, { qty: ev.target.value });
});

el.btnClear.addEventListener('click', () => {
  if (!session.count || !confirm(`Clear all ${session.count} codes from this session?`)) return;
  const previous = session.clear();
  toast('Session cleared', { action: 'Undo', onAction: () => session.replaceAll(previous) });
});

// ---------------------------------------------------------------- manual add
el.addFormat.replaceChildren(
  new Option('Manual / unknown', 'manual'),
  ...ALL_FORMATS.map((f) => new Option(formatLabel(f), f)),
);

el.btnAdd.addEventListener('click', () => {
  el.formAdd.reset();
  el.addWarn.textContent = '';
  el.dlgAdd.showModal();
  el.addValue.focus();
});

function checkManual() {
  const v = el.addValue.value.trim();
  const res = validateGtin(el.addFormat.value, v);
  el.addWarn.textContent = v && res && !res.ok ? `Warning: ${res.reason}` : '';
}
el.addValue.addEventListener('input', checkManual);
el.addFormat.addEventListener('change', checkManual);

el.formAdd.addEventListener('submit', (ev) => {
  if (ev.submitter?.value === 'cancel') return; // dialog closes itself
  const value = el.addValue.value.trim();
  if (!value) {
    ev.preventDefault();
    el.addValue.focus();
    return;
  }
  const { item } = session.add({ value, format: el.addFormat.value, qty: el.addQty.value || 1, source: 'manual' });
  flashRow(item.id);
});

// ---------------------------------------------------------------- export
function download(text, filename, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

el.btnCsv.addEventListener('click', () => download(toCSV(session.items), exportFilename('csv'), 'text/csv;charset=utf-8'));
el.btnJson.addEventListener('click', () => download(toJSON(session.items), exportFilename('json'), 'application/json'));

const canShareFiles = (() => {
  try {
    return !!navigator.canShare?.({ files: [new File(['x'], 'x.csv', { type: 'text/csv' })] });
  } catch {
    return false;
  }
})();
el.btnShare.hidden = !canShareFiles;
el.btnShare.addEventListener('click', async () => {
  const file = new File([toCSV(session.items)], exportFilename('csv'), { type: 'text/csv' });
  try {
    await navigator.share({ files: [file], title: 'Barcode session' });
  } catch (e) {
    if (e.name !== 'AbortError') toast('Share failed');
  }
});

// ---------------------------------------------------------------- settings
function syncSettingsForm() {
  el.setCooldown.value = settings.cooldownMs;
  el.setCooldownOut.textContent = `${(settings.cooldownMs / 1000).toFixed(1)} s`;
  el.setSound.checked = settings.sound;
  el.setHaptics.checked = settings.haptics;
  el.setEngine.value = settings.engine;
}

el.btnSettings.addEventListener('click', () => {
  syncSettingsForm();
  el.dlgSettings.showModal();
});

el.setCooldown.addEventListener('input', () => {
  settings.cooldownMs = Number(el.setCooldown.value);
  el.setCooldownOut.textContent = `${(settings.cooldownMs / 1000).toFixed(1)} s`;
  engine.setCooldown(settings.cooldownMs);
  saveSettings(settings);
});
el.setSound.addEventListener('change', () => {
  settings.sound = feedback.sound = el.setSound.checked;
  saveSettings(settings);
});
el.setHaptics.addEventListener('change', () => {
  settings.haptics = feedback.haptics = el.setHaptics.checked;
  saveSettings(settings);
});
el.setEngine.addEventListener('change', async () => {
  settings.engine = el.setEngine.value;
  saveSettings(settings);
  await initDetector();
});

// ---------------------------------------------------------------- toast
let toastTimer = null;
function toast(msg, { action, onAction, ms = 4000 } = {}) {
  clearTimeout(toastTimer);
  const text = Object.assign(document.createElement('span'), { textContent: msg });
  const children = [text];
  if (action) {
    const btn = Object.assign(document.createElement('button'), { type: 'button', textContent: action });
    btn.addEventListener('click', () => {
      onAction?.();
      el.toast.hidden = true;
    });
    children.push(btn);
  }
  el.toast.replaceChildren(...children);
  el.toast.hidden = false;
  toastTimer = setTimeout(() => (el.toast.hidden = true), ms);
}

const truncate = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

// ---------------------------------------------------------------- service worker
function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  let userRequestedUpdate = false;
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    reg.addEventListener('updatefound', () => {
      const sw = reg.installing;
      sw?.addEventListener('statechange', () => {
        if (sw.state === 'installed' && navigator.serviceWorker.controller) {
          toast('Update available', {
            action: 'Reload',
            ms: 15000,
            onAction: () => { userRequestedUpdate = true; sw.postMessage('skipWaiting'); },
          });
        }
      });
    });
  }).catch((e) => console.warn('SW registration failed', e));
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (userRequestedUpdate) location.reload();
  });
}

// ---------------------------------------------------------------- boot
document.addEventListener('pointerdown', () => feedback.unlock(), { once: true, capture: true });
window.addEventListener('resize', () => state.review && renderReview());

async function boot() {
  updateHud();
  renderSession();
  registerServiceWorker();
  navigator.storage?.persist?.().catch(() => {});
  const detectorReady = initDetector();
  if (!CameraController.supported || !globalThis.isSecureContext) {
    const [title, msg] = CAMERA_HELP[globalThis.isSecureContext ? 'unsupported' : 'insecure'];
    showPanel(title, msg, { showStart: false });
  } else if ((await CameraController.permissionState()) === 'granted') {
    startCamera();
  } else {
    showPanel('Scan barcodes', 'Point the rear camera at one or more barcodes. Codes are logged automatically in Live mode, or freeze a frame to pick them.');
  }
  await detectorReady;
}

boot();

// Exposed for debugging / automated checks.
globalThis.bscan = { session, engine, camera, settings, state };
