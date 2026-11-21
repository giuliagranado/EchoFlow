import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { agyConfigPath, withAgyEntry } from './harness-autonomous.mjs';
import { resolveHarnessBinary } from './claude-desktop-autonomous.mjs';
import { parseJsonlSafe } from './jsonl.mjs';

export const TASK_VERSION = '1.0';
export const DEFAULT_HASH_THRESHOLD = 16;
// Calibrated on Windows 20/11/2026: 128 px crops gave meanDiff <= 3 on the recorded page and >= 23 on other pages; 64 px overlapped (8.4 vs 8.6).
export const PRECONDITION_SIZE = 128;
export const PRECONDITION_GRID = 24;
export const PRECONDITION_MAX_MEAN_DIFF = 12;

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const REPO_ROOT_URL = new URL('../', import.meta.url).href;
const SERVER_ENTRY = resolve(REPO_ROOT, 'dist/index.js');
const FALLBACK_TIMEOUT_MS = Number(process.env.ECHOFLOW_FALLBACK_TIMEOUT_MS ?? 240000);
const NIBBLE_POPCOUNT = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];

function cleanObject(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj ?? {})) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

export function slugify(text) {
  const slug = String(text ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || 'echoflow-task';
}

export function normalizeUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') {
      parsed.port = '';
    }
    return parsed.href;
  } catch {
    return rawUrl;
  }
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function decodePng(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (buf.length < 33 || sig.some((b, i) => buf[i] !== b)) {
    throw new Error('Invalid PNG signature');
  }
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette = null;
  const idatChunks = [];
  while (pos + 8 <= buf.length) {
    const length = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const dataStart = pos + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) throw new Error(`Truncated PNG chunk: ${type}`);
    const chunk = buf.subarray(dataStart, dataEnd);
    if (type === 'IHDR') {
      if (length !== 13) throw new Error('Invalid IHDR length');
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      bitDepth = chunk[8];
      colorType = chunk[9];
      const compression = chunk[10];
      const filter = chunk[11];
      interlace = chunk[12];
      if (compression !== 0 || filter !== 0) throw new Error('Unsupported PNG compression/filter method');
      if (interlace !== 0) throw new Error('Interlaced PNGs are not supported');
    } else if (type === 'PLTE') {
      palette = chunk;
    } else if (type === 'IDAT') {
      idatChunks.push(chunk);
    } else if (type === 'IEND') {
      break;
    }
    pos = dataEnd + 4;
  }
  if (!width || !height) throw new Error('Missing PNG IHDR');
  if (![8, 16].includes(bitDepth)) throw new Error(`Unsupported PNG bit depth: ${bitDepth}`);
  const channelsByType = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const channels = channelsByType[colorType];
  if (!channels) throw new Error(`Unsupported PNG color type: ${colorType}`);
  if (colorType === 3 && !palette) throw new Error('Indexed PNG missing PLTE chunk');

  const raw = inflateSync(Buffer.concat(idatChunks));
  const sampleBytes = bitDepth / 8;
  const bpp = channels * sampleBytes;
  const stride = width * bpp;
  if (raw.length < height * (stride + 1)) {
    throw new Error('Truncated PNG image data');
  }
  const luma = new Uint8Array(width * height);
  let prev = new Uint8Array(stride);
  let offset = 0;

  for (let y = 0; y < height; y++) {
    const filterType = raw[offset++];
    const curr = new Uint8Array(stride);
    for (let i = 0; i < stride; i++) {
      const x = raw[offset + i];
      const a = i >= bpp ? curr[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      if (filterType === 0) curr[i] = x;
      else if (filterType === 1) curr[i] = (x + a) & 0xff;
      else if (filterType === 2) curr[i] = (x + b) & 0xff;
      else if (filterType === 3) curr[i] = (x + ((a + b) >> 1)) & 0xff;
      else if (filterType === 4) curr[i] = (x + paethPredictor(a, b, c)) & 0xff;
      else throw new Error(`Unsupported PNG filter type: ${filterType}`);
    }
    offset += stride;
    const rowBase = y * width;
    for (let px = 0; px < width; px++) {
      const o = px * bpp;
      if (colorType === 0 || colorType === 4) {
        luma[rowBase + px] = curr[o];
      } else if (colorType === 2 || colorType === 6) {
        const r = curr[o];
        const g = curr[o + sampleBytes];
        const bl = curr[o + sampleBytes * 2];
        luma[rowBase + px] = Math.round(0.299 * r + 0.587 * g + 0.114 * bl);
      } else if (colorType === 3) {
        const pi = curr[o] * 3;
        const r = palette[pi] ?? 0;
        const g = palette[pi + 1] ?? 0;
        const bl = palette[pi + 2] ?? 0;
        luma[rowBase + px] = Math.round(0.299 * r + 0.587 * g + 0.114 * bl);
      }
    }
    prev = curr;
  }
  return { width, height, luma };
}

export function computePngAhash(buffer) {
  const { width, height, luma } = decodePng(buffer);
  const cells = new Float64Array(256);
  let total = 0;
  for (let gy = 0; gy < 16; gy++) {
    const y0 = Math.min(height - 1, Math.floor((gy * height) / 16));
    const y1 = Math.max(y0 + 1, Math.min(height, Math.floor(((gy + 1) * height) / 16)));
    for (let gx = 0; gx < 16; gx++) {
      const x0 = Math.min(width - 1, Math.floor((gx * width) / 16));
      const x1 = Math.max(x0 + 1, Math.min(width, Math.floor(((gx + 1) * width) / 16)));
      let sum = 0;
      let count = 0;
      for (let y = y0; y < y1; y++) {
        const base = y * width;
        for (let x = x0; x < x1; x++) {
          sum += luma[base + x];
          count++;
        }
      }
      const avg = sum / count;
      cells[gy * 16 + gx] = avg;
      total += avg;
    }
  }
  const mean = total / 256;
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 256; i++) {
    if (cells[i] > mean) {
      bytes[i >> 3] |= 1 << (7 - (i & 7));
    }
  }
  return Buffer.from(bytes).toString('hex');
}

// Grayscale grid x grid area-average of the size x size crop centered at (x, y), clamped to the image; base64.
export function computePatchGray(buffer, x, y, size = PRECONDITION_SIZE, grid = PRECONDITION_GRID) {
  const { width, height, luma } = decodePng(buffer);
  const w = Math.min(size, width);
  const h = Math.min(size, height);
  const x0 = Math.max(0, Math.min(width - w, Math.round(x - w / 2)));
  const y0 = Math.max(0, Math.min(height - h, Math.round(y - h / 2)));
  const out = new Uint8Array(grid * grid);
  for (let gy = 0; gy < grid; gy++) {
    const ca = Math.min(h - 1, Math.floor((gy * h) / grid));
    const ya = y0 + ca;
    const yb = y0 + Math.max(ca + 1, Math.floor(((gy + 1) * h) / grid));
    for (let gx = 0; gx < grid; gx++) {
      const ra = Math.min(w - 1, Math.floor((gx * w) / grid));
      const xa = x0 + ra;
      const xb = x0 + Math.max(ra + 1, Math.floor(((gx + 1) * w) / grid));
      let sum = 0;
      for (let yy = ya; yy < yb; yy++) for (let xx = xa; xx < xb; xx++) sum += luma[yy * width + xx];
      out[gy * grid + gx] = Math.round(sum / ((yb - ya) * (xb - xa)));
    }
  }
  return Buffer.from(out).toString('base64');
}

export function patchMeanDiff(grayA, grayB) {
  const a = Buffer.from(grayA, 'base64');
  const b = Buffer.from(grayB, 'base64');
  if (a.length === 0 || a.length !== b.length) throw new Error('Patches must be non-empty and of equal size');
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

// Desktop steps that act on a screen point: {x, y} of the (start) target, else null.
export function pointOfStep(args) {
  const pointActions = ['click', 'double_click', 'right_click', 'move', 'scroll', 'drag'];
  if (!pointActions.includes(args?.action) || !Number.isFinite(args.x) || !Number.isFinite(args.y)) return null;
  return { x: args.x, y: args.y };
}

export function hammingDistance(hexA, hexB) {
  if (typeof hexA !== 'string' || typeof hexB !== 'string' || hexA.length !== hexB.length || hexA.length === 0) {
    throw new Error('Hashes must be non-empty hex strings of equal length');
  }
  let dist = 0;
  for (let i = 0; i < hexA.length; i++) {
    const a = Number.parseInt(hexA[i], 16);
    const b = Number.parseInt(hexB[i], 16);
    if (Number.isNaN(a) || Number.isNaN(b)) {
      throw new Error(`Invalid hex character in hash at position ${i}`);
    }
    dist += NIBBLE_POPCOUNT[a ^ b];
  }
  return dist;
}

export function validateTask(task) {
  if (!task || typeof task !== 'object' || Array.isArray(task)) throw new Error('Task must be an object');
  for (const field of ['version', 'name', 'goal']) {
    if (typeof task[field] !== 'string' || !task[field].trim()) {
      throw new Error(`Task.${field} must be a non-empty string`);
    }
  }
  if (!['browser', 'desktop'].includes(task.tool)) {
    throw new Error(`Task.tool must be 'browser' or 'desktop', got ${JSON.stringify(task.tool)}`);
  }
  if (!task.start || typeof task.start !== 'object' || Array.isArray(task.start)) {
    throw new Error('Task.start must be an object');
  }
  if (!Array.isArray(task.steps) || task.steps.length === 0) {
    throw new Error('Task.steps must be a non-empty array');
  }
  for (let i = 0; i < task.steps.length; i++) {
    const step = task.steps[i];
    if (!step || typeof step !== 'object') throw new Error(`Task.steps[${i}] must be an object`);
    if (!step.args || typeof step.args !== 'object' || typeof step.args.action !== 'string') {
      throw new Error(`Task.steps[${i}].args must be an object with string action`);
    }
    if (!step.expect || typeof step.expect !== 'object' || Array.isArray(step.expect)) {
      throw new Error(`Task.steps[${i}].expect must be an object`);
    }
    if (step.branches !== undefined) {
      if (!Array.isArray(step.branches)) throw new Error(`Task.steps[${i}].branches must be an array`);
      for (let j = 0; j < step.branches.length; j++) {
        const br = step.branches[j];
        if (!br || typeof br !== 'object' || !br.when || typeof br.when !== 'object') {
          throw new Error(`Task.steps[${i}].branches[${j}].when must be an object`);
        }
        if (br.thenSteps !== undefined) {
          if (!Array.isArray(br.thenSteps)) throw new Error(`Task.steps[${i}].branches[${j}].thenSteps must be an array`);
          for (const ts of br.thenSteps) {
            if (!ts?.args || typeof ts.args.action !== 'string' || !ts.expect || typeof ts.expect !== 'object') {
              throw new Error(`Task.steps[${i}].branches[${j}].thenSteps entries require args.action and expect`);
            }
          }
        }
      }
    }
  }
  if (!task.done || typeof task.done !== 'object' || typeof task.done.criterion !== 'string' || !task.done.criterion.trim()
    || !task.done.check || typeof task.done.check !== 'object') {
    throw new Error('Task.done must have non-empty criterion string and check object');
  }
  if (!Array.isArray(task.history)) {
    throw new Error('Task.history must be an array');
  }
  return task;
}

function browserExpectFromState(state = {}) {
  const expect = {};
  if (state.url !== undefined) expect.url = normalizeUrl(state.url);
  if (state.value !== undefined) expect.value = state.value;
  if (state.result !== undefined) expect.result = state.result;
  if (state.success !== undefined) expect.success = state.success;
  if (state.closed !== undefined) expect.closed = state.closed;
  if (state.download && typeof state.download === 'object') {
    expect.download = cleanObject({ bytes: state.download.bytes, sha256: state.download.sha256 });
  }
  return expect;
}

export async function stepsFromAuditRecords(auditDir, tool, records) {
  const steps = [];
  let prevAfter = null;
  for (const rec of records) {
    if (tool === 'browser') {
      if (!rec.action || typeof rec.action !== 'object') continue;
      steps.push({
        args: cleanObject(rec.action),
        expect: browserExpectFromState(rec.state ?? {}),
      });
    } else if (tool === 'desktop') {
      if (rec.ok !== true || !rec.params || typeof rec.params !== 'object') continue;
      const args = cleanObject(rec.params);
      let expect;
      if (args.action === 'stop' || args.action === 'close' || !rec.after) {
        expect = { ok: true };
      } else {
        const pngPath = resolve(auditDir, rec.after);
        const buf = await readFile(pngPath);
        expect = { hash: computePngAhash(buf), threshold: DEFAULT_HASH_THRESHOLD };
      }
      const step = { args, expect };
      const point = pointOfStep(args);
      const beforeFile = rec.before ?? prevAfter;
      if (point && beforeFile) {
        const gray = computePatchGray(await readFile(resolve(auditDir, beforeFile)), point.x, point.y);
        step.precondition = {
          ...point, size: PRECONDITION_SIZE, grid: PRECONDITION_GRID, gray, maxMeanDiff: PRECONDITION_MAX_MEAN_DIFF,
        };
      }
      steps.push(step);
      if (rec.after) prevAfter = rec.after;
    }
  }
  return steps;
}

export function proposeDoneCriterion(task) {
  if (!task || !Array.isArray(task.steps) || task.steps.length === 0) {
    throw new Error('Cannot propose done criterion for task without steps');
  }
  if (task.tool === 'browser') {
    const last = task.steps[task.steps.length - 1];
    const expect = cleanObject(last.expect);
    const parts = [];
    if (expect.success !== undefined) parts.push(`success=${JSON.stringify(expect.success)}`);
    if (expect.result !== undefined) parts.push(`result=${JSON.stringify(expect.result)}`);
    if (expect.value !== undefined) parts.push(`value=${JSON.stringify(expect.value)}`);
    if (expect.download?.sha256) parts.push(`download=${expect.download.bytes}B (${expect.download.sha256.slice(0, 12)})`);
    const summary = parts.length > 0 ? parts.join(', ') : 'completed';
    return {
      criterion: `Final browser state at ${expect.url ?? '/'}: ${summary}`,
      check: {
        type: 'browser_state',
        expect,
      },
    };
  }
  const visualStep = [...task.steps].reverse().find(s => typeof s.expect?.hash === 'string');
  if (visualStep) {
    const threshold = visualStep.expect.threshold ?? DEFAULT_HASH_THRESHOLD;
    return {
      criterion: `Final desktop screenshot matches hash ${visualStep.expect.hash.slice(0, 16)}... (Hamming distance <= ${threshold})`,
      check: {
        type: 'desktop_hash',
        hash: visualStep.expect.hash,
        threshold,
      },
    };
  }
  return {
    criterion: 'Desktop session completed without errors',
    check: { type: 'desktop_hash' },
  };
}

export async function recordTask({ auditDir, tool, goal, name, start = {} }) {
  if (!['browser', 'desktop'].includes(tool)) {
    throw new Error(`--tool must be 'browser' or 'desktop', got ${JSON.stringify(tool)}`);
  }
  if (typeof goal !== 'string' || !goal.trim()) {
    throw new Error('--goal must be a non-empty string');
  }
  const absAuditDir = resolve(auditDir);
  const logName = tool === 'browser' ? 'browser.jsonl' : 'desktop.jsonl';
  const raw = await readFile(resolve(absAuditDir, logName), 'utf8');
  const records = parseJsonlSafe(raw);
  if (records.length === 0) {
    throw new Error(`No audit records found in ${resolve(absAuditDir, logName)}`);
  }
  const steps = await stepsFromAuditRecords(absAuditDir, tool, records);
  if (steps.length === 0) {
    throw new Error(`No valid steps recorded from ${resolve(absAuditDir, logName)}`);
  }
  const resolvedStart = { ...start };
  if (tool === 'browser') {
    if (!resolvedStart.fixturePath) resolvedStart.fixturePath = 'fixtures/acceptance/index.html';
    if (!resolvedStart.urlPath && records[0]?.state?.url) {
      try { resolvedStart.urlPath = new URL(records[0].state.url).pathname; } catch {}
    }
    if (!resolvedStart.notes) resolvedStart.notes = 'EchoFlow browser fixture';
  } else {
    if (!resolvedStart.platform) resolvedStart.platform = records[0]?.platform ?? process.platform;
    if (!resolvedStart.notes) resolvedStart.notes = 'EchoFlow desktop session';
  }

  const draftTask = {
    version: TASK_VERSION,
    name: name?.trim() || slugify(goal),
    goal: goal.trim(),
    tool,
    start: resolvedStart,
    steps,
    done: { criterion: 'Pending', check: {} },
    history: [
      {
        timestamp: new Date().toISOString(),
        event: 'recorded',
        tool,
        auditDir: basename(absAuditDir),
        stepsCount: steps.length,
      },
    ],
  };
  draftTask.done = proposeDoneCriterion(draftTask);
  return validateTask(draftTask);
}

export function extractState(result) {
  if (result.structuredContent && typeof result.structuredContent === 'object') {
    return result.structuredContent;
  }
  const textBlock = (result.content ?? []).find(c => c.type === 'text');
  if (!textBlock) return {};
  try {
    return JSON.parse(textBlock.text);
  } catch {
    if (textBlock.text === 'closed') return { closed: true };
    return { rawText: textBlock.text };
  }
}

export function extractImageBase64(result) {
  const imageBlock = (result.content ?? []).find(c => c.type === 'image' && typeof c.data === 'string');
  return imageBlock?.data ?? null;
}

export function checkBrowserExpect(expect, state) {
  for (const [key, expectedVal] of Object.entries(expect ?? {})) {
    if (key === 'url') {
      const normExp = normalizeUrl(expectedVal);
      const normAct = normalizeUrl(state?.url);
      if (normExp !== normAct) {
        return { ok: false, reason: `Expected url=${JSON.stringify(normExp)}, got ${JSON.stringify(normAct)}`, expected: expectedVal, actual: state?.url };
      }
      continue;
    }
    if (key === 'download') {
      const actDl = state?.download;
      if (!actDl) {
        return { ok: false, reason: 'Expected download metadata, got none', expected: expectedVal, actual: null };
      }
      if (expectedVal?.bytes !== undefined && actDl.bytes !== expectedVal.bytes) {
        return { ok: false, reason: `Expected download.bytes=${expectedVal.bytes}, got ${actDl.bytes}`, expected: expectedVal, actual: actDl };
      }
      if (expectedVal?.sha256 !== undefined && actDl.sha256 !== expectedVal.sha256) {
        return { ok: false, reason: `Expected download.sha256=${expectedVal.sha256}, got ${actDl.sha256}`, expected: expectedVal, actual: actDl };
      }
      continue;
    }
    if (state?.[key] !== expectedVal) {
      return {
        ok: false,
        reason: `Expected ${key}=${JSON.stringify(expectedVal)}, got ${JSON.stringify(state?.[key])}`,
        expected: expectedVal,
        actual: state?.[key],
      };
    }
  }
  return { ok: true };
}

export function checkDesktopExpect(expect, state, imageBase64) {
  if (expect?.ok !== undefined && state?.ok !== expect.ok) {
    return { ok: false, reason: `Expected ok=${expect.ok}, got ${state?.ok}`, expected: expect.ok, actual: state?.ok };
  }
  if (typeof expect?.hash === 'string') {
    if (!imageBase64) {
      return { ok: false, reason: 'Expected screenshot image for desktop hash check, got none', expected: expect.hash, actual: null };
    }
    const actualHash = computePngAhash(Buffer.from(imageBase64, 'base64'));
    const threshold = expect.threshold ?? DEFAULT_HASH_THRESHOLD;
    const distance = hammingDistance(actualHash, expect.hash);
    if (distance > threshold) {
      return {
        ok: false,
        reason: `Screenshot Hamming distance ${distance} exceeds threshold ${threshold}`,
        expected: { hash: expect.hash, threshold },
        actual: { hash: actualHash, distance },
      };
    }
    return { ok: true, distance };
  }
  return { ok: true };
}

export function checkDesktopPrecondition(pre, imageBase64) {
  if (!imageBase64) {
    return { ok: false, reason: `no screenshot available to verify target region at (${pre.x},${pre.y})`, expected: pre, actual: null };
  }
  const gray = computePatchGray(Buffer.from(imageBase64, 'base64'), pre.x, pre.y, pre.size, pre.grid);
  const meanDiff = patchMeanDiff(gray, pre.gray);
  const max = pre.maxMeanDiff ?? PRECONDITION_MAX_MEAN_DIFF;
  if (meanDiff > max) {
    return {
      ok: false,
      reason: `target region at (${pre.x},${pre.y}) differs from recording: meanDiff=${meanDiff.toFixed(2)} exceeds ${max}`,
      expected: { x: pre.x, y: pre.y, maxMeanDiff: max },
      actual: { meanDiff },
    };
  }
  return { ok: true, meanDiff };
}

export function checkDone(done, tool, lastState, lastImageBase64) {
  const check = done?.check;
  if (!check || typeof check !== 'object' || !check.type) return { ok: true };
  if (check.type === 'browser_state' && check.expect) {
    return checkBrowserExpect(check.expect, lastState ?? {});
  }
  if (check.type === 'desktop_hash' && typeof check.hash === 'string') {
    return checkDesktopExpect({ hash: check.hash, threshold: check.threshold }, lastState ?? {}, lastImageBase64);
  }
  return { ok: true };
}

function resolveHarnessCommand(bin, cmdArgs) {
  if (/\.(mjs|cjs|js)$/i.test(bin)) {
    return { command: process.execPath, args: [bin, ...cmdArgs] };
  }
  return { command: bin, args: cmdArgs };
}

function buildFallbackPrompt(task, harness, deviation) {
  const toolDesc = harness === 'agy'
    ? `the echoflow MCP server's ${task.tool} tool (call_mcp_tool with ServerName echoflow and ToolName ${task.tool})`
    : `the echoflow ${task.tool} MCP tool (mcp__echoflow__${task.tool})`;
  const forbidden = harness === 'agy'
    ? 'Do not use built-in browser_* tools, shell, other MCP servers or subagents; the only file you may read is the echoflow tool schema.'
    : 'Do not use shell, file tools, other MCP servers or subagents.';
  return [
    `EchoFlow task fallback recovery for "${task.name}".`,
    `Goal: ${task.goal}`,
    `Done criterion: ${task.done.criterion}`,
    `Deviation detected at step ${deviation.stepIndex} (${JSON.stringify(deviation.args)}): ${deviation.reason}.`,
    `Use only ${toolDesc}. ${forbidden}`,
    `Open the session/fixture from the initial state, inspect observations, and perform all steps required to satisfy the done criterion. Finish concisely once complete.`,
  ].join('\n');
}

async function runFallbackHarness({ task, harness, deviation, fixtureUrl }) {
  if (!['claude', 'agy'].includes(harness)) {
    throw new Error(`--fallback must be 'claude' or 'agy', got ${JSON.stringify(harness)}`);
  }
  const fallbackDir = await mkdtemp(join(tmpdir(), `echoflow-fallback-${harness}-`));
  const auditDir = resolve(fallbackDir, 'audit');
  const workDir = resolve(fallbackDir, 'workspace');
  await mkdir(auditDir, { recursive: true });
  await mkdir(workDir, { recursive: true });

  const env = task.tool === 'browser'
    ? {
        ECHOFLOW_BROWSER: '1',
        ECHOFLOW_FIXTURE_URL: fixtureUrl,
        ECHOFLOW_ARTIFACT_DIR: auditDir,
        ECHOFLOW_AUDIT_DIR: auditDir,
        ECHOFLOW_HARNESS: harness,
      }
    : {
        ECHOFLOW_DESKTOP: '1',
        ECHOFLOW_AUDIT_DIR: auditDir,
        ECHOFLOW_HARNESS: `${harness}-desktop`,
        ...Object.fromEntries(
          ['DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']
            .filter(k => process.env[k])
            .map(k => [k, process.env[k]]),
        ),
      };

  const { command: bin } = resolveHarnessBinary(harness);
  const prompt = buildFallbackPrompt(task, harness, deviation);
  const events = [];
  let output = '';
  let errors = '';
  let child;
  let timer;

  const spawnHarness = async () => {
    let cmdArgs;
    if (harness === 'claude') {
      const mcpConfig = resolve(fallbackDir, 'mcp-config.json');
      await writeFile(
        mcpConfig,
        JSON.stringify({ mcpServers: { echoflow: { command: process.execPath, args: [SERVER_ENTRY], env } } }, null, 2),
      );
      const model = process.env.ECHOFLOW_CLAUDE_MODEL ?? 'sonnet';
      cmdArgs = [
        '-p', prompt,
        '--mcp-config', mcpConfig,
        '--strict-mcp-config',
        '--tools', '',
        '--allowedTools', `mcp__echoflow__${task.tool}`,
        '--permission-mode', 'dontAsk',
        '--no-session-persistence',
        '--output-format', 'stream-json',
        '--verbose',
        '--model', model,
      ];
    } else {
      cmdArgs = [
        '-p', prompt,
        '--output-format', 'stream-json',
        '--dangerously-skip-permissions',
        ...(process.env.ECHOFLOW_AGY_MODEL ? ['--model', process.env.ECHOFLOW_AGY_MODEL] : []),
      ];
    }
    const resolved = resolveHarnessCommand(bin, cmdArgs);
    child = spawn(resolved.command, resolved.args, { cwd: workDir, stdio: ['ignore', 'pipe', 'pipe'] });
    timer = setTimeout(() => { child?.kill(); }, FALLBACK_TIMEOUT_MS);
    child.stderr.on('data', d => { errors = (errors + d).slice(-12000); });
    createInterface({ input: child.stdout }).on('line', line => {
      output += line + '\n';
      try { events.push(JSON.parse(line)); } catch {}
    });
    const [exitCode] = await once(child, 'close');
    return exitCode;
  };

  try {
    const exitCode = harness === 'agy'
      ? await withAgyEntry(
          agyConfigPath(),
          () => {
            const addArgs = [
              'mcp', 'add',
              ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
              'echoflow', '--', process.execPath, SERVER_ENTRY,
            ];
            const addCmd = resolveHarnessCommand(bin, addArgs);
            execFileSync(addCmd.command, addCmd.args, { stdio: 'ignore' });
          },
          spawnHarness,
        )
      : await spawnHarness();

    if (exitCode !== 0) {
      throw new Error(`Fallback harness '${harness}' exited with code ${exitCode}${errors ? `: ${errors.trim()}` : ''}`);
    }
    const logName = task.tool === 'browser' ? 'browser.jsonl' : 'desktop.jsonl';
    const rawAudit = await readFile(resolve(auditDir, logName), 'utf8').catch(() => '');
    const records = parseJsonlSafe(rawAudit);
    const fallbackSteps = await stepsFromAuditRecords(auditDir, task.tool, records);
    if (fallbackSteps.length === 0) {
      throw new Error(`Fallback harness '${harness}' recorded 0 MCP steps in ${logName}`);
    }
    const lastRec = records[records.length - 1];
    let lastState = task.tool === 'browser' ? (lastRec?.state ?? {}) : (lastRec?.result ?? { ok: lastRec?.ok });
    let lastImageBase64 = null;
    if (task.tool === 'desktop' && lastRec?.after) {
      lastImageBase64 = (await readFile(resolve(auditDir, lastRec.after))).toString('base64');
    }
    return { fallbackSteps, lastState, lastImageBase64, eventsCount: events.length, output };
  } finally {
    clearTimeout(timer);
    child?.kill();
    await rm(fallbackDir, { recursive: true, force: true });
  }
}

export function matchesBranchCondition(when, tool, state, imageBase64) {
  if (!when || typeof when !== 'object') return false;
  if (tool === 'browser') {
    return checkBrowserExpect(when, state).ok;
  }
  return checkDesktopExpect(when, state, imageBase64).ok;
}

export async function compileIntent({ goal, tool = 'browser', steps, done, name, start = {}, cacheDir } = {}) {
  if (typeof goal !== 'string' || !goal.trim()) throw new Error('compileIntent requires a non-empty goal');
  const taskName = name?.trim() || slugify(goal);
  if (cacheDir) {
    const cachedPath = resolve(cacheDir, `${taskName}.json`);
    try {
      const existing = validateTask(JSON.parse(await readFile(cachedPath, 'utf8')));
      return { cached: true, modelCalls: 0, path: cachedPath, task: existing };
    } catch {}
  }
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new Error('compileIntent requires compiled steps when no cached task exists');
  }
  const task = validateTask({
    version: TASK_VERSION,
    name: taskName,
    goal: goal.trim(),
    tool,
    start: tool === 'browser' ? { fixturePath: 'fixtures/acceptance/index.html', urlPath: '/', ...start } : { platform: process.platform, ...start },
    steps,
    done: done ?? proposeDoneCriterion({ tool, steps }),
    history: [{ timestamp: new Date().toISOString(), event: 'intent-compiled', tool, stepsCount: steps.length }],
  });
  let outPath = null;
  if (cacheDir) {
    await mkdir(resolve(cacheDir), { recursive: true });
    outPath = resolve(cacheDir, `${taskName}.json`);
    await writeFile(outPath, JSON.stringify(task, null, 2) + '\n', 'utf8');
  }
  return { cached: false, modelCalls: 1, path: outPath, task };
}

export async function replayTask(task, options = {}) {
  validateTask(task);
  if (task.tool === 'desktop' && !options.allowUnverified) {
    const idx = task.steps.findIndex(st => pointOfStep(st.args) && !st.precondition);
    if (idx >= 0) {
      throw new Error(`Refusing to replay: desktop step ${idx} (${task.steps[idx].args.action}) has no precondition, so a wrong screen would go undetected. Re-record the task or pass --allow-unverified.`);
    }
  }
  const fixtureUrl = options.fixtureUrl
    ?? process.env.ECHOFLOW_FIXTURE_URL
    ?? task.start?.fixtureUrl
    ?? 'http://127.0.0.1:4317';
  const tempArtifacts = !options.artifactDir && !process.env.ECHOFLOW_ARTIFACT_DIR
    ? await mkdtemp(join(tmpdir(), 'echoflow-replay-'))
    : null;
  const artifactDir = options.artifactDir ?? process.env.ECHOFLOW_ARTIFACT_DIR ?? tempArtifacts;
  const auditDir = options.auditDir ?? process.env.ECHOFLOW_AUDIT_DIR;

  const childEnv = {
    ...process.env,
    ECHOFLOW_ARTIFACT_DIR: artifactDir,
  };
  delete childEnv.ECHOFLOW_HEADED;
  if (task.tool === 'browser') {
    childEnv.ECHOFLOW_BROWSER = '1';
    childEnv.ECHOFLOW_FIXTURE_URL = fixtureUrl;
    delete childEnv.ECHOFLOW_DESKTOP;
  } else {
    childEnv.ECHOFLOW_DESKTOP = '1';
    delete childEnv.ECHOFLOW_BROWSER;
  }
  if (auditDir) childEnv.ECHOFLOW_AUDIT_DIR = auditDir;
  else delete childEnv.ECHOFLOW_AUDIT_DIR;

  const client = options.client ?? new Client({ name: 'echoflow-task-replay', version: '0.1.0' });
  const transport = options.client ? undefined : new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_ENTRY],
    env: childEnv,
    stderr: 'pipe',
  });

  let deviation = null;
  let lastState = null;
  let lastImageBase64 = null;
  let executed = 0;

  try {
    await client.connect(transport);
    for (let i = 0; i < task.steps.length; i++) {
      const step = task.steps[i];
      if (task.tool === 'desktop' && step.precondition) {
        const pre = checkDesktopPrecondition(step.precondition, lastImageBase64);
        if (!pre.ok) {
          deviation = { stepIndex: i, args: step.args, reason: pre.reason, expected: pre.expected, actual: pre.actual };
          break;
        }
      }
      const result = await client.callTool({ name: task.tool, arguments: step.args });
      if (result.isError) {
        const msg = (result.content ?? []).find(c => c.type === 'text')?.text ?? 'MCP tool returned isError';
        deviation = { stepIndex: i, args: step.args, reason: `Tool error: ${msg}`, expected: step.expect, actual: { isError: true, error: msg } };
        break;
      }
      const state = extractState(result);
      const imageBase64 = extractImageBase64(result);
      let branchHandled = false;
      if (Array.isArray(step.branches)) {
        for (const br of step.branches) {
          if (!matchesBranchCondition(br.when, task.tool, state, imageBase64)) continue;
          if (br.stopIfMatched) {
            return {
              ok: false,
              mode: 'replay',
              stoppedByBranch: true,
              reason: br.reason ?? `Guarded branch matched at step ${i}`,
              stepsExecuted: executed,
              task,
            };
          }
          executed++;
          lastState = state;
          if (imageBase64) lastImageBase64 = imageBase64;
          for (const ts of br.thenSteps ?? []) {
            const subRes = await client.callTool({ name: task.tool, arguments: ts.args });
            if (subRes.isError) {
              const msg = (subRes.content ?? []).find(c => c.type === 'text')?.text ?? 'MCP tool returned isError';
              deviation = { stepIndex: i, args: ts.args, reason: `Branch tool error: ${msg}`, expected: ts.expect, actual: { isError: true, error: msg } };
              break;
            }
            const subState = extractState(subRes);
            const subImg = extractImageBase64(subRes);
            const subCheck = task.tool === 'browser'
              ? checkBrowserExpect(ts.expect, subState)
              : checkDesktopExpect(ts.expect, subState, subImg);
            if (!subCheck.ok) {
              deviation = { stepIndex: i, args: ts.args, reason: subCheck.reason, expected: subCheck.expected, actual: subCheck.actual };
              break;
            }
            executed++;
            lastState = subState;
            if (subImg) lastImageBase64 = subImg;
          }
          branchHandled = true;
          break;
        }
      }
      if (deviation) break;
      if (branchHandled) continue;
      const check = task.tool === 'browser'
        ? checkBrowserExpect(step.expect, state)
        : checkDesktopExpect(step.expect, state, imageBase64);
      if (!check.ok) {
        deviation = { stepIndex: i, args: step.args, reason: check.reason, expected: check.expected, actual: check.actual };
        break;
      }
      executed++;
      lastState = state;
      if (imageBase64) lastImageBase64 = imageBase64;
    }

    if (!deviation) {
      const doneRes = checkDone(task.done, task.tool, lastState, lastImageBase64);
      if (!doneRes.ok) {
        deviation = {
          stepIndex: task.steps.length,
          args: null,
          reason: `Done check failed: ${doneRes.reason}`,
          expected: doneRes.expected,
          actual: doneRes.actual,
        };
      }
    }
  } finally {
    const closeAction = task.tool === 'browser' ? { action: 'close' } : { action: 'stop' };
    await client.callTool({ name: task.tool, arguments: closeAction }).catch(() => {});
    await client.close().catch(() => {});
    if (tempArtifacts) await rm(tempArtifacts, { recursive: true, force: true });
  }

  if (!deviation) {
    return { ok: true, mode: 'replay', stepsExecuted: executed, fallbackUsed: false, task };
  }

  if (!options.fallback) {
    return { ok: false, mode: 'replay', stepsExecuted: executed, fallbackUsed: false, deviation, task };
  }

  const fb = await runFallbackHarness({ task, harness: options.fallback, deviation, fixtureUrl });
  const doneAfterFb = checkDone(task.done, task.tool, fb.lastState, fb.lastImageBase64);
  if (!doneAfterFb.ok) {
    throw new Error(`Fallback completed but done.check failed: ${doneAfterFb.reason}`);
  }

  const replacedTailCount = task.steps.length - deviation.stepIndex;
  const updatedTask = {
    ...task,
    steps: [...task.steps.slice(0, deviation.stepIndex), ...fb.fallbackSteps],
    history: [
      ...task.history,
      {
        timestamp: new Date().toISOString(),
        event: 'fallback',
        harness: options.fallback,
        failedStep: deviation.stepIndex,
        reason: deviation.reason,
        replacedTailCount,
        newTailCount: fb.fallbackSteps.length,
        totalSteps: deviation.stepIndex + fb.fallbackSteps.length,
      },
    ],
  };

  if (options.taskPath) {
    await writeFile(resolve(options.taskPath), JSON.stringify(updatedTask, null, 2) + '\n', 'utf8');
  }

  return {
    ok: true,
    mode: 'replay',
    stepsExecuted: executed,
    fallbackUsed: true,
    harness: options.fallback,
    failedStep: deviation.stepIndex,
    replacedTailCount,
    newTailCount: fb.fallbackSteps.length,
    totalSteps: updatedTask.steps.length,
    task: updatedTask,
  };
}

export function compileTask(task) {
  validateTask(task);
  // shortcut: the standalone script lacks the pre-action region check (checkDesktopPrecondition); add it before allowing desktop compile.
  if (task.tool === 'desktop') throw new Error('compile supports browser tasks only; replay desktop tasks with `task replay`, which checks each target region before acting');
  const taskLiteral = JSON.stringify(task, null, 2);
  const repoRootUrlLiteral = JSON.stringify(REPO_ROOT_URL);
  return `// Auto-generated standalone EchoFlow task replay script (CP4 / PDF-27)
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';

const REPO_ROOT_URL = ${repoRootUrlLiteral};
const DEFAULT_HASH_THRESHOLD = ${DEFAULT_HASH_THRESHOLD};
const NIBBLE_POPCOUNT = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];

export const TASK = ${taskLiteral};

async function loadSdk(specifier, fallbackSubpath) {
  try {
    return await import(specifier);
  } catch {
    return await import(new URL(fallbackSubpath, REPO_ROOT_URL).href);
  }
}

function normalizeUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') parsed.port = '';
    return parsed.href;
  } catch {
    return rawUrl;
  }
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePng(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (buf.length < 33 || sig.some((b, i) => buf[i] !== b)) throw new Error('Invalid PNG signature');
  let pos = 8, width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0, palette = null;
  const idatChunks = [];
  while (pos + 8 <= buf.length) {
    const length = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const chunk = buf.subarray(pos + 8, pos + 8 + length);
    if (type === 'IHDR') {
      width = chunk.readUInt32BE(0); height = chunk.readUInt32BE(4);
      bitDepth = chunk[8]; colorType = chunk[9]; interlace = chunk[12];
      if (interlace !== 0) throw new Error('Interlaced PNGs are not supported');
    } else if (type === 'PLTE') palette = chunk;
    else if (type === 'IDAT') idatChunks.push(chunk);
    else if (type === 'IEND') break;
    pos += 12 + length;
  }
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error('Unsupported PNG color type: ' + colorType);
  const raw = inflateSync(Buffer.concat(idatChunks));
  const sampleBytes = bitDepth / 8;
  const bpp = channels * sampleBytes;
  const stride = width * bpp;
  const luma = new Uint8Array(width * height);
  let prev = new Uint8Array(stride);
  let offset = 0;
  for (let y = 0; y < height; y++) {
    const filterType = raw[offset++];
    const curr = new Uint8Array(stride);
    for (let i = 0; i < stride; i++) {
      const x = raw[offset + i];
      const a = i >= bpp ? curr[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      if (filterType === 0) curr[i] = x;
      else if (filterType === 1) curr[i] = (x + a) & 0xff;
      else if (filterType === 2) curr[i] = (x + b) & 0xff;
      else if (filterType === 3) curr[i] = (x + ((a + b) >> 1)) & 0xff;
      else if (filterType === 4) curr[i] = (x + paethPredictor(a, b, c)) & 0xff;
      else throw new Error('Unsupported PNG filter type: ' + filterType);
    }
    offset += stride;
    for (let px = 0; px < width; px++) {
      const o = px * bpp;
      if (colorType === 0 || colorType === 4) luma[y * width + px] = curr[o];
      else if (colorType === 2 || colorType === 6) {
        luma[y * width + px] = Math.round(0.299 * curr[o] + 0.587 * curr[o + sampleBytes] + 0.114 * curr[o + sampleBytes * 2]);
      } else {
        const pi = curr[o] * 3;
        luma[y * width + px] = Math.round(0.299 * (palette[pi] ?? 0) + 0.587 * (palette[pi + 1] ?? 0) + 0.114 * (palette[pi + 2] ?? 0));
      }
    }
    prev = curr;
  }
  return { width, height, luma };
}

function computePngAhash(buffer) {
  const { width, height, luma } = decodePng(buffer);
  const cells = new Float64Array(256);
  let total = 0;
  for (let gy = 0; gy < 16; gy++) {
    const y0 = Math.min(height - 1, Math.floor((gy * height) / 16));
    const y1 = Math.max(y0 + 1, Math.min(height, Math.floor(((gy + 1) * height) / 16)));
    for (let gx = 0; gx < 16; gx++) {
      const x0 = Math.min(width - 1, Math.floor((gx * width) / 16));
      const x1 = Math.max(x0 + 1, Math.min(width, Math.floor(((gx + 1) * width) / 16)));
      let sum = 0, count = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) { sum += luma[y * width + x]; count++; }
      }
      const avg = sum / count;
      cells[gy * 16 + gx] = avg;
      total += avg;
    }
  }
  const mean = total / 256;
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 256; i++) if (cells[i] > mean) bytes[i >> 3] |= 1 << (7 - (i & 7));
  return Buffer.from(bytes).toString('hex');
}

function hammingDistance(hexA, hexB) {
  let dist = 0;
  for (let i = 0; i < hexA.length; i++) {
    dist += NIBBLE_POPCOUNT[Number.parseInt(hexA[i], 16) ^ Number.parseInt(hexB[i], 16)];
  }
  return dist;
}

function extractState(result) {
  if (result.structuredContent && typeof result.structuredContent === 'object') return result.structuredContent;
  const textBlock = (result.content ?? []).find(c => c.type === 'text');
  if (!textBlock) return {};
  try { return JSON.parse(textBlock.text); }
  catch { return textBlock.text === 'closed' ? { closed: true } : { rawText: textBlock.text }; }
}

function checkExpect(tool, expect, state, imageBase64) {
  if (tool === 'browser') {
    for (const [key, expectedVal] of Object.entries(expect ?? {})) {
      if (key === 'url') {
        if (normalizeUrl(expectedVal) !== normalizeUrl(state?.url)) {
          return 'Expected url=' + JSON.stringify(normalizeUrl(expectedVal)) + ', got ' + JSON.stringify(normalizeUrl(state?.url));
        }
      } else if (key === 'download') {
        const dl = state?.download;
        if (!dl) return 'Expected download metadata, got none';
        if (expectedVal?.bytes !== undefined && dl.bytes !== expectedVal.bytes) return 'Download bytes mismatch';
        if (expectedVal?.sha256 !== undefined && dl.sha256 !== expectedVal.sha256) return 'Download sha256 mismatch';
      } else if (state?.[key] !== expectedVal) {
        return 'Expected ' + key + '=' + JSON.stringify(expectedVal) + ', got ' + JSON.stringify(state?.[key]);
      }
    }
    return null;
  }
  if (expect?.ok !== undefined && state?.ok !== expect.ok) return 'Expected ok=' + expect.ok + ', got ' + state?.ok;
  if (typeof expect?.hash === 'string') {
    if (!imageBase64) return 'Expected screenshot image, got none';
    const distance = hammingDistance(computePngAhash(Buffer.from(imageBase64, 'base64')), expect.hash);
    const threshold = expect.threshold ?? DEFAULT_HASH_THRESHOLD;
    if (distance > threshold) return 'Screenshot Hamming distance ' + distance + ' exceeds threshold ' + threshold;
  }
  return null;
}

export async function run() {
  const { Client } = await loadSdk('@modelcontextprotocol/sdk/client/index.js', 'node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js');
  const { StdioClientTransport } = await loadSdk('@modelcontextprotocol/sdk/client/stdio.js', 'node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js');
  const serverPath = process.env.ECHOFLOW_SERVER_PATH ?? fileURLToPath(new URL('dist/index.js', REPO_ROOT_URL));
  const tempDir = process.env.ECHOFLOW_ARTIFACT_DIR ? null : await mkdtemp(join(tmpdir(), 'echoflow-compiled-'));
  const env = { ...process.env, ECHOFLOW_ARTIFACT_DIR: process.env.ECHOFLOW_ARTIFACT_DIR ?? tempDir };
  delete env.ECHOFLOW_HEADED;
  if (TASK.tool === 'browser') {
    env.ECHOFLOW_BROWSER = '1';
    env.ECHOFLOW_FIXTURE_URL = process.env.ECHOFLOW_FIXTURE_URL ?? TASK.start?.fixtureUrl ?? 'http://127.0.0.1:4317';
    delete env.ECHOFLOW_DESKTOP;
  } else {
    env.ECHOFLOW_DESKTOP = '1';
    delete env.ECHOFLOW_BROWSER;
  }

  const client = new Client({ name: 'echoflow-compiled-task', version: '0.1.0' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [serverPath], env, stderr: 'pipe' });
  let lastState = null, lastImage = null;
  try {
    await client.connect(transport);
    for (let i = 0; i < TASK.steps.length; i++) {
      const step = TASK.steps[i];
      const result = await client.callTool({ name: TASK.tool, arguments: step.args });
      if (result.isError) {
        const msg = (result.content ?? []).find(c => c.type === 'text')?.text ?? 'Tool error';
        throw new Error('Deviation at step ' + i + ': ' + msg);
      }
      const state = extractState(result);
      const imageBase64 = (result.content ?? []).find(c => c.type === 'image')?.data ?? null;
      const err = checkExpect(TASK.tool, step.expect, state, imageBase64);
      if (err) throw new Error('Deviation at step ' + i + ': ' + err);
      lastState = state;
      if (imageBase64) lastImage = imageBase64;
    }
    const check = TASK.done?.check;
    if (check?.type === 'browser_state' && check.expect) {
      const err = checkExpect('browser', check.expect, lastState ?? {}, lastImage);
      if (err) throw new Error('Done check failed: ' + err);
    } else if (check?.type === 'desktop_hash' && typeof check.hash === 'string') {
      const err = checkExpect('desktop', { hash: check.hash, threshold: check.threshold }, lastState ?? {}, lastImage);
      if (err) throw new Error('Done check failed: ' + err);
    }
    return { ok: true, name: TASK.name, stepsExecuted: TASK.steps.length };
  } finally {
    const closeAction = TASK.tool === 'browser' ? { action: 'close' } : { action: 'stop' };
    await client.callTool({ name: TASK.tool, arguments: closeAction }).catch(() => {});
    await client.close().catch(() => {});
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const summary = await run();
    console.log(JSON.stringify(summary));
  } catch (error) {
    console.error(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
  }
}
`;
}

export async function confirmCriterion(taskPath, { yes = false, input = process.stdin, output = process.stdout } = {}) {
  const absPath = resolve(taskPath);
  const task = validateTask(JSON.parse(await readFile(absPath, 'utf8')));
  const proposed = proposeDoneCriterion(task);
  output.write(`Proposed done.criterion: ${proposed.criterion}\n`);
  output.write(`Proposed done.check: ${JSON.stringify(proposed.check)}\n`);

  let accepted = Boolean(yes);
  if (!yes) {
    output.write('Confirm done criterion? [y/N] ');
    const rl = createInterface({ input });
    const answer = await new Promise(res => {
      let resolved = false;
      rl.once('line', line => { resolved = true; rl.close(); res(line); });
      rl.once('close', () => { if (!resolved) res(''); });
    });
    accepted = /^(y|yes|s|sim)$/i.test(String(answer).trim());
  }

  if (!accepted) {
    output.write('Criterion not confirmed; task file unchanged.\n');
    return { confirmed: false, proposed, task };
  }

  const now = new Date().toISOString();
  const updatedTask = {
    ...task,
    done: {
      ...proposed,
      confirmed: true,
      confirmedAt: now,
    },
    history: [
      ...task.history,
      { timestamp: now, event: 'criterion-confirmed', criterion: proposed.criterion },
    ],
  };
  await writeFile(absPath, JSON.stringify(updatedTask, null, 2) + '\n', 'utf8');
  return { confirmed: true, proposed, task: updatedTask };
}

function parseFlags(args) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--yes' || a === '-y') {
      flags.yes = true;
    } else if (a === '--allow-unverified') {
      flags.allowUnverified = true;
    } else if (a.startsWith('--') || a === '-o') {
      const key = a === '-o' ? 'output' : a.slice(2);
      const val = args[i + 1];
      if (val === undefined) throw new Error(`Missing value for flag ${a}`);
      flags[key] = val;
      i++;
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

function usage() {
  return [
    'Usage:',
    '  node scripts/task.mjs record <audit-dir> --tool browser|desktop --goal "..." [-o task.json] [--name "..."]',
    '  node scripts/task.mjs compile <task.json> [-o replay.mjs]',
    '  node scripts/task.mjs replay <task.json> [--fallback claude|agy] [--allow-unverified]',
    '  node scripts/task.mjs criterion <task.json> [--yes]',
    '  node scripts/task.mjs intent <cache-dir> --goal "..." [--tool browser|desktop]',
  ].join('\n');
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === '--help' || command === '-h') {
    console.log(usage());
    return;
  }
  const { positional, flags } = parseFlags(rest);

  if (command === 'record') {
    const auditDir = positional[0];
    if (!auditDir) throw new Error('record requires <audit-dir>\n' + usage());
    const start = {};
    if (flags['start-url']) start.fixtureUrl = flags['start-url'];
    if (flags['fixture-path']) start.fixturePath = flags['fixture-path'];
    if (flags['start-notes']) start.notes = flags['start-notes'];
    const task = await recordTask({ auditDir, tool: flags.tool, goal: flags.goal, name: flags.name, start });
    const outPath = resolve(flags.output ?? 'task.json');
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, JSON.stringify(task, null, 2) + '\n', 'utf8');
    console.log(JSON.stringify({ ok: true, output: outPath, steps: task.steps.length }));
    return;
  }

  if (command === 'compile') {
    const taskPath = positional[0];
    if (!taskPath) throw new Error('compile requires <task.json>\n' + usage());
    const task = JSON.parse(await readFile(resolve(taskPath), 'utf8'));
    const code = compileTask(task);
    const outPath = resolve(flags.output ?? 'replay.mjs');
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, code, 'utf8');
    console.log(JSON.stringify({ ok: true, output: outPath, steps: task.steps.length }));
    return;
  }

  if (command === 'replay') {
    const taskPath = positional[0];
    if (!taskPath) throw new Error('replay requires <task.json>\n' + usage());
    const absTaskPath = resolve(taskPath);
    const task = JSON.parse(await readFile(absTaskPath, 'utf8'));
    const result = await replayTask(task, {
      taskPath: absTaskPath,
      fallback: flags.fallback,
      fixtureUrl: flags['fixture-url'],
      allowUnverified: Boolean(flags.allowUnverified),
    });
    const { task: _task, ...summary } = result;
    console.log(JSON.stringify(summary));
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (command === 'criterion') {
    const taskPath = positional[0];
    if (!taskPath) throw new Error('criterion requires <task.json>\n' + usage());
    const res = await confirmCriterion(taskPath, { yes: Boolean(flags.yes) });
    if (!res.confirmed) process.exitCode = 1;
    return;
  }

  if (command === 'intent') {
    const cacheDir = positional[0];
    if (!cacheDir || !flags.goal) throw new Error('intent requires <cache-dir> and --goal\n' + usage());
    const steps = flags.steps ? JSON.parse(flags.steps) : undefined;
    const compiled = await compileIntent({
      goal: flags.goal,
      tool: flags.tool ?? 'browser',
      name: flags.name,
      cacheDir,
      steps,
    });
    console.log(JSON.stringify({ ok: true, cached: compiled.cached, modelCalls: compiled.modelCalls, path: compiled.path, name: compiled.task.name }));
    return;
  }

  throw new Error(`Unknown subcommand: ${command}\n${usage()}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
