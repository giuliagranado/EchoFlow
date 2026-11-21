import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { deflateSync } from 'node:zlib';
import { PRECONDITION_SIZE,
  DEFAULT_HASH_THRESHOLD,
  PRECONDITION_MAX_MEAN_DIFF,
  checkBrowserExpect,
  checkDesktopExpect,
  compileTask,
  computePatchGray,
  computePngAhash,
  confirmCriterion,
  decodePng,
  hammingDistance,
  patchMeanDiff,
  proposeDoneCriterion,
  recordTask,
  replayTask,
  validateTask,
} from '../scripts/task.mjs';

const execFileAsync = promisify(execFile);
const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const TASK_CLI = resolve(REPO_ROOT, 'scripts/task.mjs');

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodeSyntheticPng(width, height, colorType, pixelAt, filterMode = 0) {
  const channels = { 0: 1, 2: 3, 6: 4 }[colorType];
  const stride = width * channels;
  const raw = Buffer.alloc(height * (stride + 1));
  let prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const ftype = filterMode === 'mixed' ? (y % 5) : filterMode;
    const curr = new Uint8Array(stride);
    for (let x = 0; x < width; x++) {
      const px = pixelAt(x, y);
      for (let c = 0; c < channels; c++) curr[x * channels + c] = px[c] ?? 255;
    }
    const rowOff = y * (stride + 1);
    raw[rowOff] = ftype;
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? curr[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      let pred = 0;
      if (ftype === 1) pred = a;
      else if (ftype === 2) pred = b;
      else if (ftype === 3) pred = (a + b) >> 1;
      else if (ftype === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        pred = pa <= pb && pa <= pc ? a : (pb <= pc ? b : c);
      }
      raw[rowOff + 1 + i] = (curr[i] - pred) & 0xff;
    }
    prev = curr;
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bitDepth
  ihdr[9] = colorType;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

test('synthetic PNG decoder and 16x16 grayscale average hash handle RGB, RGBA, Grayscale and filters', () => {
  const halfPattern = (x, y) => (x < 16 ? [240, 240, 240, 255] : [20, 20, 20, 255]);
  const invertedPattern = (x, y) => (x < 16 ? [20, 20, 20, 255] : [240, 240, 240, 255]);
  const slightlyTweaked = (x, y) => ((x === 0 && y === 0) ? [0, 0, 0, 255] : halfPattern(x, y));

  const pngRgba = encodeSyntheticPng(32, 32, 6, halfPattern, 'mixed');
  const pngRgb = encodeSyntheticPng(32, 32, 2, (x, y) => halfPattern(x, y).slice(0, 3), 4);
  const pngGray = encodeSyntheticPng(32, 32, 0, (x, y) => [x < 16 ? 240 : 20], 1);
  const pngTweaked = encodeSyntheticPng(32, 32, 6, slightlyTweaked, 0);
  const pngInverted = encodeSyntheticPng(32, 32, 6, invertedPattern, 2);

  const hRgba = computePngAhash(pngRgba);
  const hRgb = computePngAhash(pngRgb);
  const hGray = computePngAhash(pngGray);
  const hTweaked = computePngAhash(pngTweaked);
  const hInverted = computePngAhash(pngInverted);

  assert.equal(hRgba.length, 64);
  assert.equal(hammingDistance(hRgba, hRgb), 0);
  assert.equal(hammingDistance(hRgba, hGray), 0);
  assert.ok(hammingDistance(hRgba, hTweaked) <= 2);
  assert.equal(hammingDistance(hRgba, hInverted), 256);

  assert.equal(checkDesktopExpect({ hash: hRgba, threshold: DEFAULT_HASH_THRESHOLD }, { ok: true }, pngTweaked.toString('base64')).ok, true);
  assert.equal(checkDesktopExpect({ hash: hRgba, threshold: DEFAULT_HASH_THRESHOLD }, { ok: true }, pngInverted.toString('base64')).ok, false);
  assert.equal(checkDesktopExpect({ hash: hRgba, threshold: 16 }, { ok: true }, null).ok, false);
  assert.throws(() => decodePng(Buffer.from('not-a-png')), /Invalid PNG signature/);
});

test('schemas/task.schema.json is valid JSON Schema with required CP4 properties', async () => {
  const raw = await readFile(resolve(REPO_ROOT, 'schemas/task.schema.json'), 'utf8');
  const schema = JSON.parse(raw);
  assert.equal(schema.type, 'object');
  assert.deepEqual(schema.required, ['version', 'name', 'goal', 'tool', 'start', 'steps', 'done', 'history']);
  assert.deepEqual(schema.properties.tool.enum, ['browser', 'desktop']);
});

test('recordTask works for desktop.jsonl + synthetic PNGs and skips failed records', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-task-desktop-'));
  try {
    const img1 = encodeSyntheticPng(32, 32, 6, (x) => (x < 16 ? [250, 250, 250, 255] : [10, 10, 10, 255]));
    const img2 = encodeSyntheticPng(32, 32, 6, (x, y) => (y < 16 ? [250, 250, 250, 255] : [10, 10, 10, 255]));
    await writeFile(join(dir, '001-open.png'), img1);
    await writeFile(join(dir, '002-click.png'), img2);
    const records = [
      { timestamp: '1', step: 1, platform: 'linux', action: 'open', params: { action: 'open' }, after: '001-open.png', ok: true },
      { timestamp: '2', step: 2, platform: 'linux', action: 'type', params: { action: 'type', text: 'bad' }, after: null, ok: false, error: 'failed' },
      { timestamp: '3', step: 2, platform: 'linux', action: 'click', params: { action: 'click', x: 100, y: 200 }, after: '002-click.png', ok: true },
      { timestamp: '4', step: 3, platform: 'linux', action: 'stop', params: { action: 'stop' }, after: '002-click.png', ok: true },
    ];
    await writeFile(join(dir, 'desktop.jsonl'), records.map(r => JSON.stringify(r)).join('\n') + '\n');

    const task = await recordTask({ auditDir: dir, tool: 'desktop', goal: 'Click target on desktop' });
    validateTask(task);
    assert.equal(task.tool, 'desktop');
    assert.equal(task.steps.length, 3);
    assert.equal(task.steps[0].expect.hash, computePngAhash(img1));
    assert.equal(task.steps[1].expect.hash, computePngAhash(img2));
    assert.deepEqual(task.steps[2].expect, { ok: true });
    assert.equal(task.done.check.type, 'desktop_hash');
    assert.equal(task.done.check.hash, computePngAhash(img2));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('record, criterion (y/n/--yes), and compile work via CLI and produce valid standalone replay.mjs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-task-cli-'));
  const auditDir = join(dir, 'audit');
  await mkdir(auditDir, { recursive: true });
  try {
    const csvHash = createHash('sha256').update('id,name\n1,EchoFlow\n').digest('hex');
    const records = [
      { timestamp: '1', action: { action: 'open' }, state: { url: 'http://127.0.0.1:51234/', value: '', result: 'Aguardando confirmação', success: 'false' } },
      { timestamp: '2', action: { action: 'fill', selector: '#message', text: 'EchoFlow OK' }, state: { url: 'http://127.0.0.1:51234/', value: 'EchoFlow OK', result: 'Aguardando confirmação', success: 'false' } },
      { timestamp: '3', action: { action: 'click', selector: 'button[type=submit]' }, state: { url: 'http://127.0.0.1:51234/', value: 'EchoFlow OK', result: 'SUCESSO: EchoFlow OK', success: 'true' } },
      { timestamp: '4', action: { action: 'download', selector: 'a[download]' }, state: { url: 'http://127.0.0.1:51234/', value: 'EchoFlow OK', result: 'SUCESSO: EchoFlow OK', success: 'true', download: { path: '/tmp/ignored.csv', bytes: 19, sha256: csvHash } } },
    ];
    await writeFile(join(auditDir, 'browser.jsonl'), records.map(r => JSON.stringify(r)).join('\n') + '\n');

    const taskPath = join(dir, 'task.json');
    await execFileAsync(process.execPath, [TASK_CLI, 'record', auditDir, '--tool', 'browser', '--goal', 'Confirm and download CSV', '-o', taskPath]);
    const recorded = JSON.parse(await readFile(taskPath, 'utf8'));
    assert.equal(recorded.steps.length, 4);
    assert.equal(recorded.steps[0].expect.url, 'http://127.0.0.1/');
    assert.equal(recorded.steps[3].expect.download.sha256, csvHash);
    assert.equal(recorded.steps[3].expect.download.path, undefined);

    // Check browser expectation matcher ignores loopback port differences
    assert.equal(checkBrowserExpect(recorded.steps[2].expect, { url: 'http://127.0.0.1:64321/', value: 'EchoFlow OK', result: 'SUCESSO: EchoFlow OK', success: 'true' }).ok, true);
    assert.equal(checkBrowserExpect(recorded.steps[2].expect, { url: 'http://127.0.0.1:64321/other', value: 'EchoFlow OK', result: 'SUCESSO: EchoFlow OK', success: 'true' }).ok, false);

    // Criterion interactive decline (n)
    const inNo = new PassThrough();
    const outNo = new PassThrough();
    inNo.end('n\n');
    const declined = await confirmCriterion(taskPath, { input: inNo, output: outNo });
    assert.equal(declined.confirmed, false);
    assert.equal(JSON.parse(await readFile(taskPath, 'utf8')).done.confirmed, undefined);

    // Criterion interactive accept (y)
    const inYes = new PassThrough();
    const outYes = new PassThrough();
    inYes.end('y\n');
    const accepted = await confirmCriterion(taskPath, { input: inYes, output: outYes });
    assert.equal(accepted.confirmed, true);
    assert.equal(JSON.parse(await readFile(taskPath, 'utf8')).done.confirmed, true);

    // Criterion --yes non-interactive via CLI
    await execFileAsync(process.execPath, [TASK_CLI, 'criterion', taskPath, '--yes']);
    const afterCliYes = JSON.parse(await readFile(taskPath, 'utf8'));
    assert.equal(afterCliYes.done.confirmed, true);
    assert.equal(afterCliYes.done.check.type, 'browser_state');

    // Compile standalone replay.mjs outside repo and syntax-check it
    const replayPath = join(dir, 'replay.mjs');
    await execFileAsync(process.execPath, [TASK_CLI, 'compile', taskPath, '-o', replayPath]);
    const compiled = await readFile(replayPath, 'utf8');
    assert.match(compiled, /@modelcontextprotocol\/sdk\/client\/index\.js/);
    assert.match(compiled, /StdioClientTransport/);
    assert.match(compiled, /dist\/index\.js/);
    await execFileAsync(process.execPath, ['--check', replayPath]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

import { spawn } from 'node:child_process';

function runCliWithStdin(args, stdinText) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [TASK_CLI, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('error', rejectPromise);
    child.on('close', code => resolvePromise({ code, stdout, stderr }));
    child.stdin.end(stdinText);
  });
}

test('criterion CLI prompts y/n on stdin and exits accordingly', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-crit-stdin-'));
  try {
    const taskPath = join(dir, 'task.json');
    const task = {
      version: '1.0',
      name: 'sample',
      goal: 'Sample goal',
      tool: 'browser',
      start: {},
      steps: [{ args: { action: 'open' }, expect: { url: 'http://127.0.0.1/', value: '', result: 'OK', success: 'true' } }],
      done: { criterion: 'Pending', check: {} },
      history: [],
    };
    await writeFile(taskPath, JSON.stringify(task, null, 2));

    const noRes = await runCliWithStdin(['criterion', taskPath], 'n\n');
    assert.equal(noRes.code, 1);
    assert.match(noRes.stdout, /Confirm done criterion\? \[y\/N\]/);
    assert.equal(JSON.parse(await readFile(taskPath, 'utf8')).done.confirmed, undefined);

    const yesRes = await runCliWithStdin(['criterion', taskPath], 'y\n');
    assert.equal(yesRes.code, 0, yesRes.stderr);
    const updated = JSON.parse(await readFile(taskPath, 'utf8'));
    assert.equal(updated.done.confirmed, true);
    assert.equal(updated.done.check.type, 'browser_state');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// --- desktop preconditions (wrong-screen guard) ---

// 200x120 screens. 'form': white page, grey header, dark-bordered text field near (100,60).
const SCREEN_W = 200;
const SCREEN_H = 120;
function formScreen(noise = 0) {
  return encodeSyntheticPng(SCREEN_W, SCREEN_H, 2, (x, y) => {
    let v = 250;
    if (y < 14) v = 120;
    else if (x >= 60 && x < 140 && y >= 50 && y < 70) v = (x < 62 || x >= 138 || y < 52 || y >= 68) ? 20 : 235;
    if (x >= 70 && x < 90 && y >= 56 && y < 64) v = 40; // typed text
    if (noise) v += ((x * 7 + y * 13) % (2 * noise + 1)) - noise;
    return [v, v, v];
  });
}
const blankScreen = () => encodeSyntheticPng(SCREEN_W, SCREEN_H, 2, () => [255, 255, 255]);
// 'index' layout: two big dark cards, no field under (100,60).
const indexScreen = () => encodeSyntheticPng(SCREEN_W, SCREEN_H, 2, (x, y) => {
  const v = y < 14 ? 120 : ((x >= 40 && x < 100 && y >= 30 && y < 100) || (x >= 110 && x < 180 && y >= 30 && y < 100)) ? 60 : 250;
  return [v, v, v];
});

test('precondition: identical, noisy, blank and different-layout patches vs recorded text-field patch', () => {
  const rec = computePatchGray(formScreen(), 100, 60);
  assert.equal(Buffer.from(rec, 'base64').length, 24 * 24);
  const same = patchMeanDiff(rec, computePatchGray(formScreen(), 100, 60));
  const noisy = patchMeanDiff(rec, computePatchGray(formScreen(5), 100, 60));
  const blank = patchMeanDiff(rec, computePatchGray(blankScreen(), 100, 60));
  const other = patchMeanDiff(rec, computePatchGray(indexScreen(), 100, 60));
  console.log(`meanDiff same=${same} noisy=${noisy.toFixed(2)} blank=${blank.toFixed(2)} otherLayout=${other.toFixed(2)}`);
  assert.equal(same, 0);
  assert.ok(noisy > 0 && noisy <= PRECONDITION_MAX_MEAN_DIFF, `noisy=${noisy}`);
  assert.ok(blank > PRECONDITION_MAX_MEAN_DIFF, `blank=${blank}`);
  assert.ok(other > PRECONDITION_MAX_MEAN_DIFF, `other=${other}`);
  // coordinates outside the image are clamped, never throw
  assert.equal(Buffer.from(computePatchGray(formScreen(), -50, 9999), 'base64').length, 24 * 24);
});

test('recordTask fills desktop preconditions from before-screenshots (rec.before or previous after)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-task-pre-'));
  try {
    await writeFile(join(dir, '001.png'), formScreen());
    await writeFile(join(dir, '002.png'), blankScreen());
    await writeFile(join(dir, '003.png'), indexScreen());
    const records = [
      { step: 1, params: { action: 'open' }, after: '001.png', ok: true },
      { step: 2, params: { action: 'click', x: 100, y: 60 }, after: '002.png', ok: true },
      { step: 3, params: { action: 'type', text: 'hi' }, after: '002.png', ok: true },
      { step: 4, params: { action: 'scroll', x: 20, y: 30, dy: 3 }, before: '003.png', after: '003.png', ok: true },
    ];
    await writeFile(join(dir, 'desktop.jsonl'), records.map(r => JSON.stringify(r)).join('\n') + '\n');
    const task = await recordTask({ auditDir: dir, tool: 'desktop', goal: 'precondition recording' });
    assert.equal(task.steps[0].precondition, undefined);
    assert.equal(task.steps[2].precondition, undefined);
    assert.deepEqual(
      { ...task.steps[1].precondition, gray: undefined },
      { x: 100, y: 60, size: PRECONDITION_SIZE, grid: 24, gray: undefined, maxMeanDiff: PRECONDITION_MAX_MEAN_DIFF },
    );
    assert.equal(task.steps[1].precondition.gray, computePatchGray(formScreen(), 100, 60));
    assert.equal(task.steps[3].precondition.gray, computePatchGray(indexScreen(), 20, 30));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// Every non-close reply shows `screen`; records the actions it was asked to perform.
function fakeDesktopClient(screen) {
  const calls = [];
  return {
    calls,
    connect: async () => {},
    close: async () => {},
    callTool: async ({ arguments: args }) => {
      calls.push(args.action);
      if (args.action === 'stop' || args.action === 'close') return { content: [{ type: 'text', text: '{"ok":true}' }] };
      return {
        structuredContent: { ok: true },
        content: [{ type: 'text', text: '{"ok":true}' }, { type: 'image', data: screen.toString('base64'), mimeType: 'image/png' }],
      };
    },
  };
}

function desktopTask() {
  const form = formScreen();
  const pre = { x: 100, y: 60, size: PRECONDITION_SIZE, grid: 24, gray: computePatchGray(form, 100, 60), maxMeanDiff: PRECONDITION_MAX_MEAN_DIFF };
  const expect = { hash: computePngAhash(form), threshold: 16 };
  return {
    version: '1.0', name: 'pre', goal: 'g', tool: 'desktop', start: {},
    steps: [
      { args: { action: 'open' }, expect: { ok: true } },
      { args: { action: 'click', x: 100, y: 60 }, expect, precondition: pre },
      { args: { action: 'type', text: 'hi' }, expect },
    ],
    done: { criterion: 'form visible', check: { type: 'desktop_hash', hash: computePngAhash(form), threshold: 16 } },
    history: [],
  };
}

test('replay with fake MCP client stops BEFORE sending a click when the target region differs', async () => {
  const fake = fakeDesktopClient(indexScreen()); // open shows a different page
  const res = await replayTask(desktopTask(), { client: fake, artifactDir: tmpdir() });
  assert.equal(res.ok, false);
  assert.equal(res.stepsExecuted, 1);
  assert.equal(res.deviation.stepIndex, 1);
  assert.match(res.deviation.reason, /target region at \(100,60\) differs from recording: meanDiff=/);
  assert.ok(!fake.calls.includes('click'), `click was sent: ${fake.calls}`);
  assert.ok(!fake.calls.includes('type'));
});

test('replay with fake MCP client proceeds when screens match', async () => {
  const fake = fakeDesktopClient(formScreen(3));
  const res = await replayTask(desktopTask(), { client: fake, artifactDir: tmpdir() });
  assert.equal(res.ok, true, JSON.stringify(res.deviation));
  assert.equal(res.stepsExecuted, 3);
  assert.deepEqual(fake.calls.slice(0, 3), ['open', 'click', 'type']);
});

test('replay refuses old desktop tasks without preconditions unless allowUnverified', async () => {
  const task = desktopTask();
  delete task.steps[1].precondition;
  const fake = fakeDesktopClient(indexScreen());
  await assert.rejects(replayTask(task, { client: fake, artifactDir: tmpdir() }), /no precondition.*--allow-unverified/s);
  assert.equal(fake.calls.length, 0);
  const res = await replayTask(task, { client: fakeDesktopClient(formScreen()), artifactDir: tmpdir(), allowUnverified: true });
  assert.equal(res.ok, true, JSON.stringify(res.deviation));
});
