import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Deduper } from '../src/core/dedupe.js';
import { SessionStore, MemoryStorage } from '../src/core/session.js';
import { toCSV, toJSON, csvCell, guardFormula, exportFilename } from '../src/core/export.js';
import { fitTransform, toDisplay, toSource, pointInPolygon, hitTest } from '../src/core/geometry.js';
import { validateGtin, REQUIRED_FORMATS, canonicalize } from '../src/core/formats.js';
import { normalize } from '../src/core/detector.js';
import { ScanEngine } from '../src/core/scanner.js';
import { pickRearCamera } from '../src/core/camera.js';

const qr = (value) => ({ format: 'qr_code', value });

test('deduper: first sighting is fresh, continuous presence never re-logs', () => {
  const d = new Deduper({ cooldownMs: 1500 });
  assert.equal(d.process([qr('A')], 0).length, 1);
  for (let t = 100; t <= 10_000; t += 100) assert.equal(d.process([qr('A')], t).length, 0, `t=${t}`);
});

test('deduper: re-logs only after being out of view >= cooldown', () => {
  const d = new Deduper({ cooldownMs: 1500 });
  d.process([qr('A')], 0);
  assert.equal(d.process([], 1000).length, 0);
  assert.equal(d.process([qr('A')], 1400).length, 0, 'gap 1400 < 1500 bridged');
  assert.equal(d.process([qr('A')], 2899).length, 0);
  assert.equal(d.process([qr('A')], 4400).length, 1, 'gap 1501 >= cooldown');
});

test('deduper: multiple codes per frame, in-frame duplicates counted once, format matters', () => {
  const d = new Deduper({ cooldownMs: 1500 });
  const fresh = d.process([qr('A'), qr('B'), qr('A'), { format: 'code_128', value: 'A' }], 0);
  assert.deepEqual(fresh.map((x) => `${x.format}:${x.value}`), ['qr_code:A', 'qr_code:B', 'code_128:A']);
  assert.equal(d.process([qr('A'), qr('B'), qr('C')], 50).length, 1);
});

test('deduper: cooldown is configurable at runtime', () => {
  const d = new Deduper({ cooldownMs: 1500 });
  d.process([qr('A')], 0);
  d.setCooldown(300);
  assert.equal(d.process([qr('A')], 400).length, 1);
  assert.equal(d.isCooling('qr_code', 'A', 500), true);
  assert.equal(d.isCooling('qr_code', 'A', 800), false);
});

test('session: add merges by format+value, persists, reloads', () => {
  const storage = new MemoryStorage();
  let t = Date.UTC(2026, 0, 1, 12, 0, 0);
  const now = () => new Date((t += 1000));
  const s = new SessionStore({ storage, now });
  assert.equal(s.add({ value: '0123', format: 'ean_13' }).isNew, true);
  assert.equal(s.add({ value: '0123', format: 'ean_13' }).isNew, false);
  s.add({ value: '0123', format: 'code_128' });
  assert.equal(s.count, 2);
  const ean = s.find('ean_13', '0123');
  assert.equal(ean.qty, 2);
  assert.equal(ean.scans, 2);
  assert.ok(ean.lastScanned > ean.firstScanned);
  assert.equal(s.items[0].format, 'code_128', 'newest activity first');

  const reloaded = new SessionStore({ storage });
  assert.equal(reloaded.count, 2);
  assert.equal(reloaded.find('ean_13', '0123').qty, 2);
});

test('session: qty edits are sanitised; remove/restore; clear/replaceAll', () => {
  const s = new SessionStore({ storage: new MemoryStorage() });
  const { item } = s.add({ value: 'X', format: 'qr_code', qty: 3 });
  assert.equal(s.update(item.id, { qty: '7' }).qty, 7);
  assert.equal(s.update(item.id, { qty: -5 }).qty, 7, 'negative rejected');
  assert.equal(s.update(item.id, { qty: 'abc' }).qty, 7, 'NaN rejected');
  assert.equal(s.update(item.id, { qty: 2.9 }).qty, 2, 'floored');
  assert.equal(s.update(item.id, { qty: 0 }).qty, 0, 'zero allowed');
  s.add({ value: 'Y', format: 'qr_code' });
  const removed = s.remove(item.id);
  assert.equal(s.count, 1);
  s.restore(removed.item, removed.index);
  assert.deepEqual(s.items.map((i) => i.value), ['Y', 'X']);
  const prev = s.clear();
  assert.equal(s.count, 0);
  s.replaceAll(prev);
  assert.equal(s.count, 2);
  assert.throws(() => s.add({ value: '  ', format: 'manual' }));
});

test('session: corrupt storage and failing storage do not crash', () => {
  const bad = new MemoryStorage();
  bad.setItem('bscan.session.v1', '{not json');
  assert.equal(new SessionStore({ storage: bad }).count, 0);
  const full = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); }, removeItem() {} };
  const s = new SessionStore({ storage: full });
  s.add({ value: 'A', format: 'qr_code' });
  assert.equal(s.count, 1);
  assert.ok(s.persistError);
});

test('session: emits change events', () => {
  const s = new SessionStore({ storage: new MemoryStorage() });
  const reasons = [];
  s.addEventListener('change', (e) => reasons.push(e.detail.reason));
  const { item } = s.add({ value: 'A', format: 'qr_code' });
  s.add({ value: 'A', format: 'qr_code' });
  s.update(item.id, { qty: 5 });
  s.remove(item.id);
  assert.deepEqual(reasons, ['add', 'increment', 'update', 'remove']);
});

test('csv: escaping, formula guard, BOM, columns', () => {
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('line1\nline2'), '"line1\nline2"');
  assert.equal(guardFormula('=SUM(A1)'), "'=SUM(A1)");
  assert.equal(guardFormula('+1'), "'+1");
  assert.equal(guardFormula('@x'), "'@x");
  assert.equal(guardFormula('-cmd'), "'-cmd");
  assert.equal(guardFormula('-42'), '-42');
  assert.equal(guardFormula('0012345'), '0012345');
  const items = [{ value: 'https://x.y/?a=1,b', format: 'qr_code', qty: 2, scans: 3, firstScanned: 'F', lastScanned: 'L', source: 'live' }];
  const csv = toCSV(items);
  assert.ok(csv.startsWith('﻿value,format,quantity,scans,first_scanned,last_scanned,source\r\n'));
  assert.ok(csv.includes('"https://x.y/?a=1,b",qr_code,2,3,F,L,live\r\n'));
  assert.ok(!toCSV(items, { bom: false }).startsWith('﻿'));
});

test('json export: shape and totals', () => {
  const items = [
    { id: '1', value: 'A', format: 'qr_code', qty: 2, scans: 1, firstScanned: 'F', lastScanned: 'L', source: 'live' },
    { id: '2', value: 'B', format: 'ean_13', qty: 5, scans: 2, firstScanned: 'F', lastScanned: 'L', source: 'manual' },
  ];
  const out = JSON.parse(toJSON(items, { exportedAt: 'T' }));
  assert.equal(out.exportedAt, 'T');
  assert.equal(out.count, 2);
  assert.equal(out.totalQuantity, 7);
  assert.deepEqual(Object.keys(out.items[0]), ['id', 'value', 'format', 'quantity', 'scans', 'firstScanned', 'lastScanned', 'source']);
  assert.match(exportFilename('csv', new Date(2026, 11, 12, 9, 5, 7)), /^bscan-session-20261212-090507\.csv$/);
});

test('geometry: cover/contain transforms round-trip', () => {
  const cover = fitTransform(1920, 1080, 400, 600, 'cover');
  assert.equal(cover.scale, 600 / 1080);
  assert.ok(cover.dx < 0 && cover.dy === 0);
  const contain = fitTransform(1920, 1080, 400, 600, 'contain');
  assert.equal(contain.scale, 400 / 1920);
  assert.ok(contain.dy > 0 && contain.dx === 0);
  for (const t of [cover, contain]) {
    const p = { x: 960, y: 540 };
    const back = toSource(toDisplay(p, t), t);
    assert.ok(Math.abs(back.x - p.x) < 1e-9 && Math.abs(back.y - p.y) < 1e-9);
    assert.deepEqual(toDisplay(p, t), { x: 200, y: 300 }, 'centre maps to centre');
  }
});

test('geometry: point-in-polygon and hit testing (rotated + thin 1D codes)', () => {
  const diamond = [{ x: 50, y: 0 }, { x: 100, y: 50 }, { x: 50, y: 100 }, { x: 0, y: 50 }];
  assert.equal(pointInPolygon({ x: 50, y: 50 }, diamond), true);
  assert.equal(pointInPolygon({ x: 5, y: 5 }, diamond), false);
  const thin = [{ x: 200, y: 100 }, { x: 400, y: 100 }, { x: 400, y: 104 }, { x: 200, y: 104 }];
  const dets = [{ points: diamond }, { points: thin }];
  assert.equal(hitTest({ x: 50, y: 50 }, dets), 0);
  assert.equal(hitTest({ x: 300, y: 112 }, dets), -1, 'outside without padding');
  assert.equal(hitTest({ x: 300, y: 112 }, dets, 10), 1, 'padding catches thin barcode');
  assert.equal(hitTest({ x: 900, y: 900 }, dets, 10), -1);
});

test('formats: GS1 check digits', () => {
  assert.deepEqual(validateGtin('ean_13', '4006381333931'), { ok: true });
  assert.deepEqual(validateGtin('upc_a', '036000291452'), { ok: true });
  assert.deepEqual(validateGtin('ean_8', '96385074'), { ok: true });
  assert.equal(validateGtin('ean_13', '4006381333932').ok, false);
  assert.equal(validateGtin('upc_a', '12345').ok, false);
  assert.equal(validateGtin('qr_code', 'anything'), null);
  assert.deepEqual(REQUIRED_FORMATS, ['upc_a', 'ean_13', 'code_128', 'qr_code', 'data_matrix']);
});

test('detector.normalize: maps BarcodeDetector results', () => {
  const n = normalize({
    format: 'qr_code', rawValue: 'hi',
    boundingBox: { x: 1, y: 2, width: 3, height: 4 },
    cornerPoints: [{ x: 1, y: 2 }, { x: 4, y: 2 }, { x: 4, y: 6 }, { x: 1, y: 6 }],
  });
  assert.deepEqual(n, { format: 'qr_code', value: 'hi', box: { x: 1, y: 2, width: 3, height: 4 }, points: [{ x: 1, y: 2 }, { x: 4, y: 2 }, { x: 4, y: 6 }, { x: 1, y: 6 }] });
  const noPts = normalize({ format: 'ean_13', rawValue: '1', boundingBox: { x: 0, y: 0, width: 10, height: 5 }, cornerPoints: [] });
  assert.equal(noPts.points.length, 4, 'falls back to box corners');
});

test('scan engine: emits frame for every detection pass and fresh only past cooldown', async () => {
  let t = 0;
  const frames = [[qr('A'), qr('B')], [qr('A'), qr('B')], [qr('A')], [], [qr('B')]];
  let i = 0;
  const detector = { detect: async () => frames[Math.min(i++, frames.length - 1)] };
  const engine = new ScanEngine({ detector, cooldownMs: 1000, minIntervalMs: 0, clock: () => (t += 300) });
  const seenFrames = [];
  const fresh = [];
  engine.addEventListener('frame', (e) => seenFrames.push(e.detail.detections.length));
  engine.addEventListener('fresh', (e) => fresh.push(...e.detail.detections.map((d) => d.value)));
  engine.start({ videoWidth: 640, videoHeight: 480, readyState: 4 });
  await new Promise((r) => setTimeout(r, 60));
  engine.stop();
  assert.deepEqual(seenFrames.slice(0, 5), [2, 2, 1, 0, 1]);
  // A and B fresh at first frame; B absent for frames 3-4 (~1200ms of clock) → fresh again at frame 5.
  assert.deepEqual(fresh.slice(0, 3), ['A', 'B', 'B']);
});

test('camera: rear camera picking prefers the main sensor', () => {
  const devs = [
    { deviceId: 'f', label: 'Front Camera' },
    { deviceId: 'uw', label: 'Back Ultra Wide Camera' },
    { deviceId: 'main', label: 'Back Camera' },
    { deviceId: 'tele', label: 'Back Telephoto Camera' },
  ];
  assert.equal(pickRearCamera(devs), 'main');
  assert.equal(pickRearCamera([{ deviceId: 'a', label: 'camera2 0, facing back' }]), 'a');
  assert.equal(pickRearCamera([{ deviceId: 'a', label: '' }]), null);
});

test('formats: EAN-13 with leading 0 is canonicalised to UPC-A', () => {
  assert.deepEqual(canonicalize({ format: 'ean_13', value: '0036000291452' }), { format: 'upc_a', value: '036000291452' });
  assert.deepEqual(canonicalize({ format: 'ean_13', value: '4006381333931' }), { format: 'ean_13', value: '4006381333931' });
  assert.deepEqual(canonicalize({ format: 'code_128', value: '0036000291452' }), { format: 'code_128', value: '0036000291452' });
  const n = normalize({ format: 'ean_13', rawValue: '0036000291452', cornerPoints: [], boundingBox: { x: 0, y: 0, width: 1, height: 1 } });
  assert.equal(n.format, 'upc_a');
});
