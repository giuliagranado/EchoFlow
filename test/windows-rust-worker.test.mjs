import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { DesktopSession, defaultDesktopWorker, RUST_WORKER_CANDIDATES } from '../dist/desktop.js';

const [distExe, nativeExe] = RUST_WORKER_CANDIDATES;
const only = (...paths) => p => paths.includes(p);

test('defaultDesktopWorker auto-selects the Rust worker and falls back to windows.ps1', () => {
  assert.match(distExe, /dist[\\/]echoflow-win-worker\.exe$/);
  assert.match(nativeExe, /native[\\/]win-worker[\\/]target[\\/]release[\\/]echoflow-win-worker\.exe$/);
  assert.deepEqual(defaultDesktopWorker({}, 'win32', only(distExe, nativeExe)), { command: distExe, args: [] });
  assert.deepEqual(defaultDesktopWorker({ ECHOFLOW_WINDOWS_WORKER: 'auto' }, 'win32', only(nativeExe)), { command: nativeExe, args: [] });
  const ps1 = defaultDesktopWorker({}, 'win32', () => false);
  assert.equal(ps1.command, 'powershell.exe');
  assert.match(ps1.args.at(-1), /scripts[\\/]desktop[\\/]windows\.ps1$/);
  assert.deepEqual(ps1.args.slice(0, 5), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File']);
});

test('defaultDesktopWorker honours ps1/powershell, ECHOFLOW_POWERSHELL and strict rust', () => {
  const all = only(distExe, nativeExe);
  for (const choice of ['ps1', 'powershell', 'PS1']) {
    assert.equal(defaultDesktopWorker({ ECHOFLOW_WINDOWS_WORKER: choice }, 'win32', all).command, 'powershell.exe');
  }
  assert.equal(defaultDesktopWorker({ ECHOFLOW_POWERSHELL: 'pwsh.exe' }, 'win32', all).command, 'pwsh.exe');
  // An explicit rust choice wins over ECHOFLOW_POWERSHELL.
  assert.equal(defaultDesktopWorker({ ECHOFLOW_WINDOWS_WORKER: 'rust', ECHOFLOW_POWERSHELL: 'pwsh.exe' }, 'win32', all).command, distExe);
  assert.throws(() => defaultDesktopWorker({ ECHOFLOW_WINDOWS_WORKER: 'rust' }, 'win32', () => false), /npm run build:win-worker/);
  assert.throws(() => defaultDesktopWorker({ ECHOFLOW_WINDOWS_WORKER: 'wasm' }, 'win32', all), /use auto, rust or ps1/);
  const linux = defaultDesktopWorker({}, 'linux', all);
  assert.equal(linux.command, '/usr/bin/python3');
  assert.match(linux.args[0], /portal\.py$/);
});

function imageSize(base64) {
  const buf = Buffer.from(base64, 'base64');
  if (buf.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return { type: 'png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  assert.equal(buf.readUInt16BE(0), 0xffd8, 'not a PNG or JPEG');
  for (let i = 2; i < buf.length;) {
    const marker = buf.readUInt16BE(i);
    if (marker >= 0xffc0 && marker <= 0xffc3) return { type: 'jpeg', height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    i += 2 + buf.readUInt16BE(i + 2);
  }
  throw new Error('JPEG without SOF');
}

const live = process.platform === 'win32' && existsSync(distExe);
const contractKeys = ['width', 'height', 'coordinateWidth', 'coordinateHeight', 'logicalWidth', 'logicalHeight', 'scale', 'monitor', 'monitors', 'dpiAwareness'];

test('Rust worker: -ReleaseOnly and --release-only exit 0 without reading stdin', { skip: !live }, () => {
  for (const flag of ['-ReleaseOnly', '--release-only']) {
    const started = Date.now();
    execFileSync(distExe, [flag], { stdio: 'ignore', timeout: 5000 });
    assert.ok(Date.now() - started < 2000, `${flag} took ${Date.now() - started} ms`);
  }
  execFileSync(distExe, [], { stdio: 'ignore', timeout: 5000, env: { ...process.env, ECHOFLOW_RELEASE_ONLY: '1' } });
});

test('Rust worker: open, list_monitors, screenshot contract, wait_until and stop (non-destructive)', { skip: !live }, async () => {
  const s = new DesktopSession(distExe, [], { steps: 100, sessionMs: 60000, requestMs: 30000 });
  try {
    const opened = await s.execute({ action: 'open' });
    assert.equal(opened.ok, true);
    assert.equal(opened.backend, 'win32-user32');
    assert.equal(opened.worker, 'rust-native');
    assert.equal(opened.coordinateSpace, 'screenshot-pixels');
    for (const k of contractKeys) assert.ok(k in opened, `open reply lacks ${k}`);
    const mon = opened.monitors[0];
    assert.deepEqual(Object.keys(mon).sort(), ['deviceName', 'height', 'id', 'left', 'primary', 'top', 'width']);
    assert.equal(opened.monitors.filter(m => m.primary).length <= 1, true);
    assert.equal(opened.monitors[0].primary || opened.monitors.every(m => !m.primary), true, 'primary monitor sorts first');
    assert.deepEqual(imageSize(opened.image), { type: 'png', width: mon.width, height: mon.height });
    assert.equal(typeof opened.workerTiming?.captureMs, 'number');

    const listed = await s.execute({ action: 'list_monitors', includeImage: false });
    assert.equal(listed.captured, false);
    assert.equal(listed.image, undefined);
    assert.deepEqual(listed.monitors, opened.monitors);

    const native = await s.execute({ action: 'screenshot', format: 'png' });
    assert.deepEqual(imageSize(native.image), { type: 'png', width: mon.width, height: mon.height });
    assert.equal(native.scale, 1);

    const jpeg = await s.execute({ action: 'screenshot', format: 'jpeg', quality: 70, maxWidth: 1280 });
    const expectW = Math.min(mon.width, 1280);
    const expectH = mon.width > 1280 ? Math.max(1, Math.round(mon.height * 1280 / mon.width)) : mon.height;
    assert.equal(jpeg.format, 'jpeg');
    assert.equal(jpeg.mimeType, 'image/jpeg');
    assert.deepEqual(imageSize(jpeg.image), { type: 'jpeg', width: expectW, height: expectH });
    assert.equal(jpeg.width, expectW);
    assert.equal(jpeg.height, expectH);
    assert.equal(jpeg.coordinateWidth, mon.width);

    const crop = await s.execute({ action: 'screenshot', crop: { x: 10, y: 10, width: 64, height: 48 } });
    assert.deepEqual(crop.crop, { x: 10, y: 10, width: Math.round(Math.ceil(64 / jpeg.scale) * jpeg.scale), height: Math.round(Math.ceil(48 / jpeg.scale) * jpeg.scale) });
    assert.deepEqual(crop.cropNative, { x: Math.floor(10 / jpeg.scale), y: Math.floor(10 / jpeg.scale), width: Math.ceil(64 / jpeg.scale), height: Math.ceil(48 / jpeg.scale) });
    assert.deepEqual(imageSize(crop.image), { type: 'png', width: crop.imageWidth, height: crop.imageHeight });
    assert.equal(crop.width, expectW, 'crop keeps the last full-capture coordinate space');

    const noImage = await s.execute({ action: 'screenshot', includeImage: false });
    assert.equal(noImage.captured, false);
    assert.equal(noImage.image, undefined);

    const stable = await s.execute({ action: 'wait_until', condition: 'screen_stable', stableMs: 200, timeoutMs: 5000, includeImage: false });
    assert.equal(stable.condition, 'screen_stable');
    assert.ok(['matched', 'timeout'].includes(stable.status));
    assert.equal(typeof stable.polls, 'number');
    assert.equal(stable.baseline, undefined, 'screen_stable compares consecutive frames');

    await assert.rejects(s.execute({ action: 'click_mark', mark: 1 }), /No elements captured/);
    const reopened = await s.execute({ action: 'open', includeImage: false });
    assert.equal(reopened.captured, false);
    const stopped = await s.execute({ action: 'stop' });
    assert.equal(stopped.stopped, true);
    await assert.rejects(s.execute({ action: 'screenshot' }), /open first/);
  } finally {
    await s.stop();
  }
});

test('Rust worker: elements returns an array (includeImage:false) and marks:true draws an image', { skip: !live }, async t => {
  const s = new DesktopSession(distExe, [], { steps: 100, sessionMs: 60000, requestMs: 30000 });
  try {
    await s.execute({ action: 'open', includeImage: false });
    let els;
    try {
      els = await s.execute({ action: 'elements', includeImage: false });
    } catch (error) {
      if (/foreground window/i.test(error.message)) return t.skip('no foreground window in this session (CI desktop)');
      throw error;
    }
    assert.equal(els.captured, false);
    assert.ok(Array.isArray(els.elements), 'elements must be an array, even when empty');
    assert.equal(els.elementsCount, els.elements.length);
    assert.ok(els.elements.length <= 200);
    assert.equal(typeof els.windowTitle, 'string');
    els.elements.forEach((e, i) => {
      assert.equal(e.id, i + 1);
      assert.deepEqual(Object.keys(e).sort(), ['automationId', 'bounds', 'center', 'controlType', 'id', 'name']);
    });
    const marked = await s.execute({ action: 'elements', marks: true });
    assert.equal(imageSize(marked.image).width, marked.width);
  } finally {
    await s.stop();
  }
});
