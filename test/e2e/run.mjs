// End-to-end checks in real Chrome (headless) with a fake camera fed by a generated image that
// contains UPC-A, EAN-13, Code 128, QR and DataMatrix codes.
//   npm run test:e2e            (CHROME_PATH=/path/to/chrome to override the browser)
import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeBarcode, prepareZXingModule } from 'zxing-wasm/writer';

const APP = fileURLToPath(new URL('../..', import.meta.url));
const SP = mkdtempSync(join(tmpdir(), 'bscan-e2e-'));
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = Number(process.env.E2E_PORT || 8099);
const URL_ = `http://localhost:${PORT}/`;
const EXPECT = ['qr_code:https://example.com/item/42', 'data_matrix:DM-LOT-7781', 'upc_a:036000291452', 'ean_13:4006381333931', 'code_128:BSCAN-128-XYZ'].sort();

// ---------------------------------------------------------------- fixtures
prepareZXingModule({ overrides: { wasmBinary: readFileSync(join(APP, 'node_modules/zxing-wasm/dist/writer/zxing_writer.wasm')).buffer }, fireImmediately: true });
const CODES = [['UPCA', '036000291452'], ['EAN13', '4006381333931'], ['Code128', 'BSCAN-128-XYZ'], ['QRCode', 'https://example.com/item/42'], ['DataMatrix', 'DM-LOT-7781']];
const svgs = [];
for (const [format, text] of CODES) {
  const r = await writeBarcode(text, { format, sizeHint: 220 });
  if (r.error) throw new Error(`${format}: ${r.error}`);
  svgs.push(r.svg);
}
const cells = svgs.map((svg, i) => `<div class="c c${i}">${svg}</div>`).join('');
const html = `<html><body style="margin:0;background:#fff;width:1280px;height:720px;position:relative">
<style>.c{position:absolute;padding:14px;background:#fff} .c svg{display:block;width:100%;height:auto}
.c0{left:40px;top:60px;width:330px}.c1{left:470px;top:60px;width:330px}.c2{left:880px;top:60px;width:360px}
.c3{left:180px;top:380px;width:250px}.c4{left:760px;top:390px;width:220px}</style>${cells}</body></html>`;
{
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720 });
await page.setContent(html);
await page.screenshot({ path: join(SP, 'multi.png') });
const jpg = await page.screenshot({ type: 'jpeg', quality: 92 });
writeFileSync(join(SP, 'multi.mjpeg'), Buffer.concat(Array(30).fill(jpg)));
await browser.close();
}

// ---------------------------------------------------------------- run
const server = spawn(process.execPath, [join(APP, 'scripts/serve.mjs')], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 400));
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${SP}/multi.mjpeg`, '--autoplay-policy=no-user-gesture-required'],
});
const results = [];
let soft = false; // checks of a forced engine the browser itself reports as incomplete are informational
const log = (name, ok, info = '') => {
  results.push({ name, ok: ok || soft, info });
  console.log(`${ok ? 'PASS' : soft ? 'INFO' : 'FAIL'}  ${name}${info ? '  — ' + info : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function newPage(settings) {
  const ctx = await browser.createBrowserContext();
  await ctx.overridePermissions(URL_, ['camera']);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.setViewport({ width: 420, height: 860, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.evaluateOnNewDocument((s) => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('bscan.settings.v1', JSON.stringify(s));
      localStorage.removeItem('bscan.session.v1');
      sessionStorage.setItem('seeded', '1');
    }
  }, settings);
  await page.goto(URL_, { waitUntil: 'load' });
  return { page, ctx, errors };
}
const keys = (page) => page.evaluate(() => bscan.session.items.map((i) => `${i.format}:${i.value}`).sort());

const hasNative = await (async () => {
  const { page, ctx } = await newPage({});
  const r = await page.evaluate(async () => (typeof BarcodeDetector === 'function' ? BarcodeDetector.getSupportedFormats() : null));
  await ctx.close();
  return r;
})();
console.log('native BarcodeDetector in this Chrome:', hasNative ? hasNative.join(',') : 'none');

const REQUIRED = ['upc_a', 'ean_13', 'code_128', 'qr_code', 'data_matrix'];
for (const engine of ['wasm', 'native', 'auto']) {
  if (engine === 'native' && !hasNative) { console.log('SKIP  native engine not present'); continue; }
  soft = engine === 'native' && REQUIRED.some((f) => !hasNative.includes(f));
  // ---- live batch mode via fake camera
  {
    const { page, ctx, errors } = await newPage({ engine, mode: 'live', cooldownMs: 1500, sound: false });
    await page.waitForFunction(() => !/Loading/.test(document.querySelector('#engine-badge').textContent), { timeout: 20000 });
    const badge = await page.$eval('#engine-badge', (e) => e.textContent);
    await page.waitForFunction(() => bscan.camera.active, { timeout: 10000 }).catch(() => {});
    await sleep(5000);
    const k = await keys(page);
    const qtys = await page.evaluate(() => bscan.session.items.map((i) => i.qty));
    log(`[${engine}→${badge}] live: all 5 required formats logged from one frame stream`, JSON.stringify(k) === JSON.stringify(EXPECT), k.join(' | '));
    log(`[${engine}] live: dedupe — each code logged once over 5s of continuous frames`, qtys.every((q) => q === 1), `qtys=${qtys}`);
    const ms = await page.$eval('#engine-badge', (e) => e.dataset.ms);
    log(`[${engine}] live: per-frame detection time`, !!ms, ms);
    await page.screenshot({ path: `${SP}/live-${engine}.png` });
    // freeze mode: no auto-logging
    await page.click('#mode-freeze');
    await page.evaluate(() => bscan.session.clear());
    await sleep(2500);
    log(`[${engine}] freeze mode: live preview does not log`, (await keys(page)).length === 0);
    await page.screenshot({ path: `${SP}/freeze-preview-${engine}.png` });
    // shutter → review → tap a code
    await page.click('#btn-shutter');
    await page.waitForFunction(() => /found/.test(document.querySelector('#review-msg').textContent), { timeout: 15000 });
    const msg = await page.$eval('#review-msg', (e) => e.textContent);
    log(`[${engine}] snapshot: detection on frozen frame`, /^5 found/.test(msg), msg);
    // tap the centre of the first detection, via real pointer event at mapped coords
    const pt = await page.evaluate(() => {
      const r = bscan.state.review; const d = r.detections.find((x) => x.format === 'qr_code');
      const c = d.points.reduce((a, p) => ({ x: a.x + p.x / 4, y: a.y + p.y / 4 }), { x: 0, y: 0 });
      const rect = document.querySelector('#review').getBoundingClientRect();
      return { x: rect.left + c.x * r.transform.scale + r.transform.dx, y: rect.top + c.y * r.transform.scale + r.transform.dy };
    });
    await page.mouse.click(pt.x, pt.y);
    await sleep(100);
    await page.screenshot({ path: `${SP}/review-${engine}.png` });
    await page.click('#btn-review-add');
    await sleep(200);
    const afterTap = await keys(page);
    log(`[${engine}] snapshot: tap-select adds only the tapped code`, JSON.stringify(afterTap) === JSON.stringify(['qr_code:https://example.com/item/42']), afterTap.join());
    log(`[${engine}] no page errors`, errors.length === 0, errors.join(' / '));
    await ctx.close();
  }
  // ---- photo import (multiple files) without camera
  {
    const { page, ctx, errors } = await newPage({ engine, mode: 'freeze', sound: false });
    await page.waitForFunction(() => !/Loading/.test(document.querySelector('#engine-badge').textContent), { timeout: 20000 });
    const input = await page.$('#file-input');
    await input.uploadFile(`${SP}/multi.png`, `${SP}/multi.png`);
    await page.waitForFunction(() => /Photo 1\/2 · (\d+ found|No codes)/.test(document.querySelector('#review-msg').textContent), { timeout: 15000 });
    await page.click('#btn-review-all');
    await page.click('#btn-review-add');
    await page.waitForFunction(() => /Photo 2\/2 · (\d+ found|No codes)/.test(document.querySelector('#review-msg').textContent), { timeout: 15000 });
    await page.click('#btn-review-all');
    await page.click('#btn-review-add');
    await sleep(200);
    const k = await keys(page);
    const qtys = await page.evaluate(() => bscan.session.items.map((i) => i.qty));
    log(`[${engine}] photo batch: 2 photos × 5 codes → 5 rows, qty 2 each`, JSON.stringify(k) === JSON.stringify(EXPECT) && qtys.every((q) => q === 2), `${k.length} rows, qtys=${qtys}`);
    log(`[${engine}] photo: review closed after last photo`, await page.$eval('#review-bar', (e) => e.hidden));
    log(`[${engine}] photo: no page errors`, errors.length === 0, errors.join(' / '));
    await ctx.close();
  }
}

soft = false;
// ---- session UI: qty edit, manual add w/ GTIN warning, delete+undo, export, persistence
{
  const { page, ctx, errors } = await newPage({ engine: 'wasm', mode: 'freeze', sound: false });
  await page.click('#btn-add');
  await page.type('#add-value', '4006381333932');
  await page.select('#add-format', 'ean_13');
  const warn = await page.$eval('#add-warn', (e) => e.textContent);
  log('manual add: GTIN check-digit warning', /check digit should be 1/.test(warn), warn);
  await page.$eval('#add-qty', (e) => (e.value = ''));
  await page.type('#add-qty', '3');
  await page.click('#form-add button[value="add"]');
  await sleep(100);
  let items = await page.evaluate(() => bscan.session.items);
  log('manual add: row created with qty 3, source manual', items.length === 1 && items[0].qty === 3 && items[0].source === 'manual');
  await page.click('.qty-inc');
  await page.click('.qty-inc');
  await page.click('.qty-dec');
  const input = await page.$('.qty-input');
  await input.evaluate((e) => (e.value = ''));
  await input.type('12');
  await page.keyboard.press('Tab');
  await sleep(100);
  items = await page.evaluate(() => bscan.session.items);
  log('qty stepper + typed edit', items[0].qty === 12, `qty=${items[0].qty}`);
  await page.reload({ waitUntil: 'load' });
  items = await page.evaluate(() => bscan.session.items);
  log('persistence across reload', items.length === 1 && items[0].qty === 12);
  const stats = await page.$eval('#session-stats', (e) => e.textContent);
  log('scan count shown', stats === '1 code · 12 units', stats);
  await page.click('.del');
  await sleep(50);
  const afterDel = await page.evaluate(() => bscan.session.count);
  await page.click('#toast button');
  await sleep(50);
  log('delete + undo', afterDel === 0 && (await page.evaluate(() => bscan.session.count)) === 1);
  const csv = await page.evaluate(async () => (await import('/src/core/export.js')).toCSV(bscan.session.items));
  log('CSV export content', /4006381333932,ean_13,12,1,/.test(csv), csv.split('\r\n')[1]);
  const cdp = await page.createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: join(SP, 'dl'), eventsEnabled: true });
  const done = new Promise((r) => cdp.on('Browser.downloadProgress', (e) => e.state === 'completed' && r(e)));
  const started = new Promise((r) => cdp.on('Browser.downloadWillBegin', (e) => r(e.suggestedFilename)));
  await page.click('#btn-json');
  const fname = await Promise.race([started, sleep(3000).then(() => null)]);
  await Promise.race([done, sleep(3000)]);
  log('JSON download triggered', /^bscan-session-\d{8}-\d{6}\.json$/.test(fname || ''), fname);
  page.on('dialog', (d) => d.accept());
  await page.click('#btn-clear');
  await sleep(50);
  log('clear (with confirm)', (await page.evaluate(() => bscan.session.count)) === 0);
  log('session UI: no page errors', errors.length === 0, errors.join(' / '));
  await page.screenshot({ path: `${SP}/session.png` });

  // ---- PWA: service worker + offline reload
  await page.evaluate(() => navigator.serviceWorker.ready);
  await sleep(1500);
  await page.setOfflineMode(true);
  await page.reload({ waitUntil: 'load' });
  const title = await page.title();
  await page.waitForFunction(() => !/Loading/.test(document.querySelector('#engine-badge').textContent), { timeout: 20000 });
  const badge = await page.$eval('#engine-badge', (e) => e.textContent);
  log('offline: app shell + WASM engine load from SW cache', /bscan/.test(title) && /ZXing/.test(badge), `${title} / ${badge}`);
  await page.setOfflineMode(false);
  await ctx.close();
}

// ---- permission denied path
{
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.evaluateOnNewDocument(() => {
    navigator.permissions.query = async () => ({ state: 'prompt' });
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('denied', 'NotAllowedError'));
  });
  await page.goto(URL_);
  const first = await page.$eval('#cam-panel-title', (e) => e.textContent);
  log('first run: camera not auto-requested, explainer + Start button shown', first === 'Scan barcodes', first);
  // photo scanning works without any camera, straight from the first-run panel
  const fileInput = await page.$('#file-input');
  await fileInput.uploadFile(`${SP}/multi.png`);
  await page.waitForFunction(() => /found|No codes/.test(document.querySelector('#review-msg').textContent), { timeout: 15000 });
  const visible = await page.evaluate(() => {
    const r = document.querySelector('#review').getBoundingClientRect();
    return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.id;
  });
  log('no-camera photo scan: review canvas visible above the panel', visible === 'review', `${visible} / ${await page.$eval('#review-msg', (e) => e.textContent)}`);
  await page.click('#btn-review-close');
  await page.click('#btn-start');
  await sleep(300);
  const t = await page.$eval('#cam-panel-title', (e) => e.textContent);
  const btn = await page.$eval('#btn-start', (e) => e.textContent);
  log('permission denied: guidance + retry shown', t === 'Camera blocked' && btn === 'Retry', `${t} / ${btn}`);
  await ctx.close();
}

// ---- no detector at all (no native, WASM blocked)
{
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setRequestInterception(true);
  page.on('request', (r) => (r.url().includes('/vendor/') ? r.abort() : r.continue()));
  await page.evaluateOnNewDocument(() => {
    delete window.BarcodeDetector;
    localStorage.setItem('bscan.settings.v1', JSON.stringify({ engine: 'auto' }));
  });
  await page.goto(URL_);
  await page.waitForFunction(() => !/Loading/.test(document.querySelector('#engine-badge').textContent), { timeout: 20000 });
  const banner = await page.$eval('#banner', (e) => (e.hidden ? '' : e.textContent));
  log('no engine: graceful banner, manual entry still available', /still add codes manually/.test(banner), await page.$eval('#engine-badge', (e) => e.textContent));
  await ctx.close();
}

await browser.close();
server.kill();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed (screenshots in ${SP})`);
process.exit(failed.length ? 1 : 0);
