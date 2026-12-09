import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createAppServer, classifyStepMutation, isLoopbackHost, proposeGoalCriterion, splitGoalStages } from '../app/server.mjs';
import { ACP_SERVER_NAME, buildFreeformPrompt, parseCliArgs, runHarnessGoal } from '../scripts/harness-run.mjs';
import { computePngAhash, validateTask } from '../scripts/task.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));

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
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function makeTinyPng(r = 40, g = 140, b = 220) {
  const width = 4;
  const height = 4;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolor RGB
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 3);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      raw[row + 1 + x * 3] = (r + x * 10) & 255;
      raw[row + 1 + x * 3 + 1] = (g + y * 10) & 255;
      raw[row + 1 + x * 3 + 2] = b;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function rawHttp({ port, path, method = 'GET', headers = {}, body = null }) {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = httpRequest({ hostname: '127.0.0.1', port, path, method, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        resolvePromise({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.on('error', rejectPromise);
    if (body) req.write(body);
    req.end();
  });
}

async function waitUntil(fn, timeoutMs = 6000, intervalMs = 50) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await new Promise(r => setTimeout(r, intervalMs));
  }
  throw new Error('Timed out waiting for condition');
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test('helper checks: loopback Host validation, criterion proposal, step mutation classification, freeform prompt', () => {
  assert.equal(isLoopbackHost('127.0.0.1:4320'), true);
  assert.equal(isLoopbackHost('localhost:4320'), true);
  assert.equal(isLoopbackHost('[::1]:4320'), true);
  assert.equal(isLoopbackHost('evil.example.com:4320'), false);
  assert.equal(isLoopbackHost('192.168.1.5:4320'), false);
  assert.equal(isLoopbackHost(''), false);

  const proposal = proposeGoalCriterion({ goal: 'Preencher EchoFlow OK e baixar CSV', mode: 'desktop', monitor: 1 });
  assert.match(proposal.criterion, /Preencher EchoFlow OK e baixar CSV/);
  assert.match(proposal.criterion, /monitor 1/);
  assert.ok(proposal.checklist.length >= 2);

  const routeStages = splitGoalStages('Abra o google chrome e veja como chegar na fatec rubens lara do estúdio phábiño');
  assert.ok(routeStages.length >= 4, `expected >= 4 stages, got ${JSON.stringify(routeStages)}`);
  assert.match(routeStages[0], /google chrome/i);
  assert.ok(routeStages.some(s => /fatec rubens lara/i.test(s)));
  assert.ok(routeStages.some(s => /Google Maps/i.test(s)));
  assert.ok(routeStages.some(s => /estúdio phábiño/i.test(s)));
  assert.ok(routeStages.some(s => /rota/i.test(s)));

  assert.equal(classifyStepMutation({ args: { action: 'type', text: 'abc' } }).altersContent, true);
  assert.equal(classifyStepMutation({ args: { action: 'fill', text: 'abc' } }).altersContent, true);
  assert.equal(classifyStepMutation({ args: { action: 'key', keys: ['Enter'] } }).altersContent, true);
  assert.equal(classifyStepMutation({ args: { action: 'key', keys: ['Control', 'Delete'] } }).altersContent, true);
  assert.equal(classifyStepMutation({ args: { action: 'click', x: 10, y: 20 } }).altersContent, false);
  assert.equal(classifyStepMutation({ args: { action: 'open' } }).altersContent, false);

  const prompt = buildFreeformPrompt({ harness: 'claude', mode: 'desktop', goal: 'Abrir relatório', criterion: 'Relatório aberto', monitor: 1 });
  assert.match(prompt, /mcp__echoflow__desktop/);
  assert.match(prompt, /Abrir relatório/);
  assert.match(prompt, /Relatório aberto/);
  assert.match(prompt, /monitor 1/);
});

test('agy ACP runs use their own MCP server name so a global "echoflow" cannot replace the audited one', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-acp-name-'));
  const fakeAgy = join(dir, 'fake-agy.mjs');
  await writeFile(fakeAgy, "console.log('fake');", 'utf8');
  const previous = process.env.ECHOFLOW_AGY_BIN;
  process.env.ECHOFLOW_AGY_BIN = fakeAgy;
  let task;
  const acpHost = { running: true, stderr: '', initializeCount: 1,
    runTask: async t => { task = t; return { sessionId: 's', stopReason: 'end_turn', eventsOutput: '', mcpSetupMs: 0, modelId: 'm' }; } };
  try {
    const auditDir = join(dir, 'run', 'desktop');
    const report = await runHarnessGoal({ harness: 'agy', goal: 'Abrir', outDir: join(dir, 'run'), auditDir, acpHost });
    assert.equal(report.error, null);
    assert.notEqual(ACP_SERVER_NAME, 'echoflow');
    assert.deepEqual(task.mcpServers.map(s => s.name), [ACP_SERVER_NAME]);
    assert.equal(task.mcpServers[0].env.ECHOFLOW_AUDIT_DIR, auditDir);
    assert.equal(task.mcpServers[0].env.ECHOFLOW_COMPACT_SCHEMA, '1');
    assert.ok(task.prompt.includes(`ServerName ${ACP_SERVER_NAME}, ToolName desktop`));
    assert.ok(task.prompt.includes(`mcp_${ACP_SERVER_NAME}_desktop`));
    assert.match(task.prompt, /Desktop actions: open \{monitor\?\}/);

    // Custom acpServerName avoids collisions across warm ACP runs, and 0-step call_mcp_tool failure is surfaced.
    const eventsOutput = [
      JSON.stringify({ event: 'step_update', step_update: { step_index: 0, tool_name: 'call_mcp_tool', state: 'DONE', error: 'failed' } }),
      JSON.stringify({ type: 'result', event: 'result', stopReason: 'end_turn', result: { status: 'SUCCESS', text: 'tool desktop is not enabled for server echoflow-app-2' } }),
    ].join('\n') + '\n';
    const acpFailHost = {
      running: true,
      stderr: '',
      initializeCount: 1,
      runTask: async t => {
        task = t;
        return { sessionId: 's2', stopReason: 'end_turn', eventsOutput, mcpSetupMs: 0, modelId: 'm' };
      },
    };
    const failAudit = join(dir, 'run-2', 'desktop');
    const failReport = await runHarnessGoal({ harness: 'agy', goal: 'Abrir', outDir: join(dir, 'run-2'), auditDir: failAudit, acpHost: acpFailHost, acpServerName: 'echoflow-app-2' });
    assert.deepEqual(task.mcpServers.map(s => s.name), ['echoflow-app-2']);
    assert.ok(task.prompt.includes('ServerName echoflow-app-2, ToolName desktop'));
    assert.equal(failReport.exitCode, 1);
    assert.match(failReport.error ?? '', /tool desktop is not enabled for server echoflow-app-2/);
  } finally {
    if (previous === undefined) delete process.env.ECHOFLOW_AGY_BIN; else process.env.ECHOFLOW_AGY_BIN = previous;
    await rm(dir, { recursive: true, force: true });
  }
  // agy stores screenshots on disk: both modes must allow reading only this session's results.
  for (const mode of ['desktop', 'browser']) {
    const agyPrompt = buildFreeformPrompt({ harness: 'agy', mode, goal: 'x' });
    assert.match(agyPrompt, /only files you may read are the echoflow tool schema and the results agy saves from this session's echoflow calls/);
    assert.match(agyPrompt, /Do not use[^;]*shell/);
    assert.doesNotMatch(buildFreeformPrompt({ harness: 'claude', mode, goal: 'x' }), /files you may read/);
  }
  // The other agy path still registers "echoflow".
  assert.ok(buildFreeformPrompt({ harness: 'agy', mode: 'desktop', goal: 'x' }).includes('ServerName echoflow, ToolName desktop'));
});

test('ECHOFLOW_COMPACT_SCHEMA=1 keeps desktop and target_act schemas under 700 bytes while enforcing full validation', async () => {
  const client = new Client({ name: 'echoflow-compact-schema-test', version: '0.1.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve(REPO_ROOT, 'dist/index.js')],
    env: { ...process.env, ECHOFLOW_DESKTOP: '1', ECHOFLOW_EXECUTOR: '1', ECHOFLOW_COMPACT_SCHEMA: '1' },
    stderr: 'pipe',
  });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    const desktop = tools.find(t => t.name === 'desktop');
    const targetAct = tools.find(t => t.name === 'target_act');
    assert.ok(desktop && targetAct);
    assert.ok(JSON.stringify(desktop).length < 700, `desktop compact schema too large: ${JSON.stringify(desktop).length}`);
    assert.ok(JSON.stringify(targetAct).length < 700, `target_act compact schema too large: ${JSON.stringify(targetAct).length}`);
    const invalidDesktop = await client.callTool({ name: 'desktop', arguments: { action: 'not_a_real_action' } });
    assert.equal(invalidDesktop.isError, true);
    const invalidTargetAct = await client.callTool({ name: 'target_act', arguments: { instruction: '   ', op: 'bad_op' } });
    assert.equal(invalidTargetAct.isError, true);
  } finally {
    await client.close();
  }
});

test('server rejects missing/wrong token and non-loopback Host on HTTP and SSE', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-app-sec-'));
  const app = createAppServer({
    port: 0,
    runsDir: join(dir, 'runs'),
    tasksDir: join(dir, 'tasks'),
    listMonitors: async () => ({ monitors: [{ id: 0, primary: true }], source: 'mock' }),
    onDesktopStop: async () => ({ ok: true, called: true }),
  });
  try {
    await app.start();
    const auditDir = join(dir, 'attached-audit');
    await mkdir(auditDir, { recursive: true });
    const run = app.attachRun({ id: 'sec-run', mode: 'desktop', auditDir, goal: 'Teste segurança' });

    // Missing token -> 401
    assert.equal((await rawHttp({ port: app.port, path: '/' })).statusCode, 401);
    assert.equal((await rawHttp({ port: app.port, path: '/styles.css' })).statusCode, 401);
    assert.equal((await rawHttp({ port: app.port, path: '/api/health' })).statusCode, 401);
    assert.equal((await rawHttp({ port: app.port, path: `/api/runs/${run.id}/events` })).statusCode, 401);

    // Wrong token -> 401
    assert.equal((await rawHttp({ port: app.port, path: '/api/health?token=wrong-token' })).statusCode, 401);
    assert.equal((await rawHttp({ port: app.port, path: `/api/runs/${run.id}/events?token=wrong-token` })).statusCode, 401);

    // Non-loopback Host -> 403 even with valid token
    const badHost = await rawHttp({
      port: app.port,
      path: `/api/health?token=${app.token}`,
      headers: { Host: 'attacker.invalid:4320' },
    });
    assert.equal(badHost.statusCode, 403);

    const badHostSse = await rawHttp({
      port: app.port,
      path: `/api/runs/${run.id}/events?token=${app.token}`,
      headers: { Host: '192.168.0.99:4320' },
    });
    assert.equal(badHostSse.statusCode, 403);

    // Valid Host + valid token -> 200
    const okRes = await rawHttp({
      port: app.port,
      path: `/api/health?token=${app.token}`,
      headers: { Host: `127.0.0.1:${app.port}` },
    });
    assert.equal(okRes.statusCode, 200);
    assert.equal(JSON.parse(okRes.body).ok, true);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('SSE streams newly appended audit lines from a temp dir', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-app-sse-'));
  const app = createAppServer({
    port: 0,
    runsDir: join(dir, 'runs'),
    tasksDir: join(dir, 'tasks'),
    listMonitors: async () => ({ monitors: [{ id: 0, primary: true }], source: 'mock' }),
    onDesktopStop: async () => ({ ok: true, called: true }),
  });

  try {
    await app.start();
    const auditDir = join(dir, 'live-audit');
    await mkdir(auditDir, { recursive: true });
    await writeFile(join(auditDir, '001-open.png'), makeTinyPng(20, 80, 180));
    await writeFile(join(auditDir, '002-click.png'), makeTinyPng(90, 190, 110));

    const run = app.attachRun({ id: 'sse-test', mode: 'desktop', auditDir, goal: 'Stream SSE' });

    const receivedSteps = [];
    let buffer = '';
    const sseReq = httpRequest({
      hostname: '127.0.0.1',
      port: app.port,
      path: `/api/runs/${run.id}/events?token=${app.token}`,
      method: 'GET',
      headers: { Host: `127.0.0.1:${app.port}`, Accept: 'text/event-stream' },
    });

    const sseConnected = new Promise((resolveConn, rejectConn) => {
      sseReq.on('response', res => {
        assert.equal(res.statusCode, 200);
        assert.match(String(res.headers['content-type']), /text\/event-stream/);
        res.setEncoding('utf8');
        res.on('data', chunk => {
          buffer += chunk;
          const frames = buffer.split('\n\n');
          buffer = frames.pop() ?? '';
          for (const frame of frames) {
            const eventLine = frame.split('\n').find(l => l.startsWith('event: '));
            const dataLine = frame.split('\n').find(l => l.startsWith('data: '));
            if (eventLine === 'event: step' && dataLine) {
              receivedSteps.push(JSON.parse(dataLine.slice(6)));
            }
          }
        });
        resolveConn(res);
      });
      sseReq.on('error', rejectConn);
    });
    sseReq.end();

    const sseRes = await sseConnected;

    const logPath = join(auditDir, 'desktop.jsonl');
    await appendFile(logPath, JSON.stringify({
      timestamp: new Date().toISOString(),
      step: 1,
      action: 'open',
      params: { action: 'open', monitor: 0 },
      after: '001-open.png',
      durationMs: 120,
      ok: true,
    }) + '\n');

    await waitUntil(() => receivedSteps.length >= 1);
    assert.equal(receivedSteps[0].action, 'open');
    assert.match(receivedSteps[0].screenshotUrl, /001-open\.png$/);

    await appendFile(logPath, JSON.stringify({
      timestamp: new Date().toISOString(),
      step: 2,
      action: 'click',
      params: { action: 'click', x: 100, y: 200 },
      after: '002-click.png',
      durationMs: 80,
      ok: true,
    }) + '\n');

    await waitUntil(() => receivedSteps.length >= 2);
    assert.equal(receivedSteps[1].action, 'click');

    // Screenshot endpoint serves PNG with token and rejects without token
    const shotNoTok = await rawHttp({ port: app.port, path: receivedSteps[0].screenshotUrl });
    assert.equal(shotNoTok.statusCode, 401);
    const shotOk = await rawHttp({ port: app.port, path: `${receivedSteps[0].screenshotUrl}?token=${app.token}` });
    assert.equal(shotOk.statusCode, 200);
    assert.equal(shotOk.headers['content-type'], 'image/png');
    // eco/balanced captures are JPEG; other files stay blocked.
    await writeFile(join(auditDir, '003-wait.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const shotUrl = name => `${receivedSteps[0].screenshotUrl.replace('001-open.png', name)}?token=${app.token}`;
    const jpg = await rawHttp({ port: app.port, path: shotUrl('003-wait.jpg') });
    assert.equal(jpg.statusCode, 200);
    assert.equal(jpg.headers['content-type'], 'image/jpeg');
    for (const name of ['desktop.jsonl', '..%2Freport.json', '..%2F003-wait.jpg', '003-wait.jpg.txt']) {
      assert.equal((await rawHttp({ port: app.port, path: shotUrl(name) })).statusCode, 400, name);
    }

    sseRes.destroy();
    sseReq.destroy();
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('start spawns FAKE harness (ECHOFLOW_CLAUDE_BIN) and stop kills process tree + triggers desktop stop', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-app-fake-'));
  const pidFile = join(dir, 'fake-harness.pid');
  const fakeBin = join(dir, 'fake-claude.mjs');

  await writeFile(fakeBin, `
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
if (process.argv.includes('--version')) {
  console.log('fake-claude 0.0.1');
  process.exit(0);
}
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid), 'utf8');
const auditDir = process.env.ECHOFLOW_AUDIT_DIR;
if (auditDir) {
  appendFileSync(join(auditDir, 'desktop.jsonl'), JSON.stringify({
    timestamp: new Date().toISOString(),
    step: 1,
    action: 'open',
    params: { action: 'open', monitor: 0 },
    after: null,
    durationMs: 25,
    ok: true,
  }) + '\\n');
}
console.log(JSON.stringify({ type: 'system', subtype: 'init', model: 'fake-model' }));
setInterval(() => {}, 1000);
`, 'utf8');

  let desktopStopCalls = 0;
  const app = createAppServer({
    port: 0,
    runsDir: join(dir, 'runs'),
    tasksDir: join(dir, 'tasks'),
    listMonitors: async () => ({ monitors: [{ id: 0, primary: true }], source: 'mock' }),
    onDesktopStop: async () => {
      desktopStopCalls++;
      return { ok: true, called: true };
    },
    harnessEnv: { ECHOFLOW_CLAUDE_BIN: fakeBin },
  });

  try {
    await app.start();

    // Must reject start without confirmed criterion (PDF-42)
    const unconfirmed = await rawHttp({
      port: app.port,
      path: `/api/runs?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ goal: 'Testar fake harness', harness: 'claude', mode: 'desktop', monitor: 0, criterionConfirmed: false }),
    });
    assert.equal(unconfirmed.statusCode, 400);

    // Start with confirmed criterion
    const started = await rawHttp({
      port: app.port,
      path: `/api/runs?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        goal: 'Testar fake harness',
        criterion: 'Fake harness iniciou e escreveu passo 1',
        criterionConfirmed: true,
        harness: 'claude',
        mode: 'desktop',
        monitor: 0,
      }),
    });
    assert.equal(started.statusCode, 201);
    const { run } = JSON.parse(started.body);
    assert.equal(run.status, 'running');

    // Wait for fake harness to write its PID file
    const pid = await waitUntil(async () => {
      const text = await readFile(pidFile, 'utf8').catch(() => '');
      const n = Number.parseInt(text.trim(), 10);
      return Number.isInteger(n) && n > 0 ? n : null;
    });
    assert.equal(isPidAlive(pid), true);

    // Wait for step 1 to appear via GET /api/runs/:id
    await waitUntil(async () => {
      const r = await rawHttp({ port: app.port, path: `/api/runs/${run.id}?token=${app.token}` });
      const data = JSON.parse(r.body);
      return data.steps.length >= 1;
    });

    // Call STOP
    const stopped = await rawHttp({
      port: app.port,
      path: `/api/runs/${run.id}/stop?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}` },
    });
    assert.equal(stopped.statusCode, 200);
    const stopBody = JSON.parse(stopped.body);
    assert.equal(stopBody.status, 'stopped');
    assert.equal(stopBody.processKilled, true);
    assert.equal(desktopStopCalls, 1);

    // Verify fake harness process tree was killed
    await waitUntil(() => !isPidAlive(pid), 5000);
    assert.equal(isPidAlive(pid), false);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('saved tasks list, preview (altera conteúdo highlights), save-from-run, and confirmed replay gate', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-app-tasks-'));
  const tasksDir = join(dir, 'tasks');
  await mkdir(tasksDir, { recursive: true });

  const pngBytes = makeTinyPng(10, 120, 200);
  const hash = computePngAhash(pngBytes);

  const sampleTask = {
    version: '1.0',
    name: 'preencher-e-enviar',
    goal: 'Digitar texto e confirmar com Enter',
    tool: 'desktop',
    start: { platform: process.platform, notes: 'Sample task' },
    steps: [
      { args: { action: 'open', monitor: 0 }, expect: { hash, threshold: 16 } },
      { args: { action: 'type', text: 'EchoFlow OK' }, expect: { hash, threshold: 16 } },
      { args: { action: 'key', keys: ['Enter'] }, expect: { hash, threshold: 16 } },
      { args: { action: 'key', keys: ['Delete'] }, expect: { hash, threshold: 16 } },
      { args: { action: 'stop' }, expect: { ok: true } },
    ],
    done: {
      criterion: 'Texto enviado com sucesso',
      check: { type: 'desktop_hash', hash, threshold: 16 },
      confirmed: true,
    },
    history: [{ timestamp: new Date().toISOString(), event: 'recorded', tool: 'desktop', stepsCount: 5 }],
  };
  validateTask(sampleTask);
  await writeFile(join(tasksDir, 'preencher-e-enviar.json'), JSON.stringify(sampleTask, null, 2));
  await mkdir(join(tasksDir, 'preencher-e-enviar.assets'), { recursive: true });
  await writeFile(join(tasksDir, 'preencher-e-enviar.assets', 'step-001.png'), pngBytes);

  let replayInvoked = 0;
  const app = createAppServer({
    port: 0,
    runsDir: join(dir, 'runs'),
    tasksDir,
    listMonitors: async () => ({ monitors: [{ id: 0, primary: true }], source: 'mock' }),
    onDesktopStop: async () => ({ ok: true, called: true }),
    replayTask: async (task) => {
      replayInvoked++;
      return { ok: true, mode: 'replay', stepsExecuted: task.steps.length, fallbackUsed: false, task };
    },
  });

  try {
    await app.start();

    // 1. List tasks
    const listRes = await rawHttp({ port: app.port, path: `/api/tasks?token=${app.token}` });
    assert.equal(listRes.statusCode, 200);
    const { tasks } = JSON.parse(listRes.body);
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].id, 'preencher-e-enviar');
    assert.equal(tasks[0].mutatingStepsCount, 3);

    // 2. Preview highlights type, Enter, Delete as "altera conteúdo"
    const prevRes = await rawHttp({ port: app.port, path: `/api/tasks/preencher-e-enviar/preview?token=${app.token}` });
    assert.equal(prevRes.statusCode, 200);
    const preview = JSON.parse(prevRes.body);
    assert.equal(preview.stepsCount, 5);
    assert.equal(preview.mutatingStepsCount, 3);
    assert.equal(preview.steps[0].altersContent, false);
    assert.equal(preview.steps[1].altersContent, true);
    assert.equal(preview.steps[1].alterLabel, 'altera conteúdo');
    assert.equal(preview.steps[1].thumbnailUrl, '/api/tasks/preencher-e-enviar/thumbnails/step-001.png');
    assert.equal(preview.steps[2].altersContent, true);
    assert.equal(preview.steps[3].altersContent, true);
    assert.equal(preview.steps[4].altersContent, false);

    // Thumbnail serves PNG
    const thumbRes = await rawHttp({ port: app.port, path: `${preview.steps[1].thumbnailUrl}?token=${app.token}` });
    assert.equal(thumbRes.statusCode, 200);
    assert.equal(thumbRes.headers['content-type'], 'image/png');

    // 3. Replay without confirmed: true must be rejected (PDF-43)
    const unconfReplay = await rawHttp({
      port: app.port,
      path: `/api/tasks/preencher-e-enviar/replay?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmed: false }),
    });
    assert.equal(unconfReplay.statusCode, 400);
    assert.equal(replayInvoked, 0);

    // 4. Replay with confirmed: true starts run and calls replayTask
    const confReplay = await rawHttp({
      port: app.port,
      path: `/api/tasks/preencher-e-enviar/replay?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmed: true }),
    });
    assert.equal(confReplay.statusCode, 202);
    const replayRunId = JSON.parse(confReplay.body).run.id;
    await waitUntil(() => app.getRun(replayRunId)?.status === 'completed');
    assert.equal(replayInvoked, 1);

    // 5. Save a finished run's audit dir into task.json using scripts/task.mjs recordTask
    const auditDir = join(dir, 'finished-run-audit');
    await mkdir(auditDir, { recursive: true });
    await writeFile(join(auditDir, '001-open.png'), pngBytes);
    await writeFile(join(auditDir, 'desktop.jsonl'), JSON.stringify({
      timestamp: new Date().toISOString(),
      step: 1,
      platform: process.platform,
      action: 'open',
      params: { action: 'open', monitor: 0 },
      after: '001-open.png',
      durationMs: 50,
      ok: true,
    }) + '\n');
    const attached = app.attachRun({
      id: 'finished-run',
      status: 'completed',
      mode: 'desktop',
      goal: 'Abrir tela e verificar',
      criterion: 'Tela aberta corretamente',
      auditDir,
    });
    const saveRes = await rawHttp({
      port: app.port,
      path: `/api/runs/${attached.id}/save?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'tarefa-gravada-app' }),
    });
    assert.equal(saveRes.statusCode, 201);
    const saved = JSON.parse(saveRes.body);
    assert.equal(saved.id, 'tarefa-gravada-app');
    assert.equal(saved.task.done.criterion, 'Tela aberta corretamente');
    validateTask(saved.task);

    const savedPreviewRes = await rawHttp({ port: app.port, path: `/api/tasks/tarefa-gravada-app/preview?token=${app.token}` });
    assert.equal(savedPreviewRes.statusCode, 200);
    assert.equal(JSON.parse(savedPreviewRes.body).steps[0].thumbnailUrl, '/api/tasks/tarefa-gravada-app/thumbnails/step-000.png');
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('installer scripts pass syntax checks without executing', () => {
  const ps1Path = resolve(REPO_ROOT, 'scripts/install.ps1');
  const shPath = resolve(REPO_ROOT, 'scripts/install.sh');

  if (process.platform === 'win32') {
    const parseCmd = `$e=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('${ps1Path.replace(/'/g, "''")}',[ref]$null,[ref]$e);if($e.Count -gt 0){$e|Out-String|Write-Error;exit 1}`;
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', parseCmd], { stdio: 'pipe', windowsHide: true });
  } else {
    execFileSync('bash', ['-n', shPath], { stdio: 'pipe' });
  }
});

test('parseCliArgs defaults agy effort to low and accepts explicit --effort', () => {
  const defaults = parseCliArgs(['--harness', 'agy', '--goal', 'Abrir Chrome']);
  assert.equal(defaults.effort, 'low');
  const explicit = parseCliArgs(['--harness', 'agy', '--goal', 'Abrir Chrome', '--effort', 'high']);
  assert.equal(explicit.effort, 'high');
});

test('POST /api/runs validates profile, forwards --profile (eco -> haiku + target_act) and reuses ONE warm ACP host for agy runs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-app-profile-'));
  const argvFile = join(dir, 'argv.json');
  const fakeBin = join(dir, 'fake-claude.mjs');
  await writeFile(fakeBin, `
import { writeFileSync } from 'node:fs';
if (process.argv.includes('--version')) { console.log('fake'); process.exit(0); }
writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify({ argv: process.argv.slice(2), profile: process.env.ECHOFLOW_PROFILE ?? null }));
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false }));
`, 'utf8');

  const hosts = [];
  class FakeHost {
    constructor(opts) { this.opts = opts; this.cancelled = 0; this.closed = 0; this.running = false; hosts.push(this); }
    cancelAll() { this.cancelled++; this.release?.(); }
    async close() { this.closed++; this.running = false; }
  }
  const calls = [];
  const runHarnessGoal = async opts => {
    calls.push(opts);
    if (opts.goal === 'hang') await new Promise(r => { opts.acpHost.release = r; });
    opts.acpHost.running = true;
    return { exitCode: 0, error: null, timedOut: false, acp: { sessionId: `s${calls.length}` } };
  };
  const app = createAppServer({
    port: 0, runsDir: join(dir, 'runs'), tasksDir: join(dir, 'tasks'),
    listMonitors: async () => ({ monitors: [{ id: 0, primary: true }], source: 'mock' }),
    onDesktopStop: async () => ({ ok: true, called: true }),
    harnessEnv: { ECHOFLOW_CLAUDE_BIN: fakeBin },
    agyBin: 'agy.exe', AcpHostClass: FakeHost, runHarnessGoal,
  });
  const post = body => rawHttp({
    port: app.port, path: `/api/runs?token=${app.token}`, method: 'POST',
    headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ criterion: 'feito', criterionConfirmed: true, mode: 'desktop', monitor: 0, ...body }),
  });
  const getRun = async id => JSON.parse((await rawHttp({ port: app.port, path: `/api/runs/${id}?token=${app.token}`, headers: { Host: `127.0.0.1:${app.port}` } })).body).run;
  try {
    await app.start();
    assert.equal((await post({ goal: 'x', harness: 'claude', profile: 'turbo' })).statusCode, 400);

    const eco = JSON.parse((await post({ goal: 'Abrir', harness: 'claude', profile: 'eco' })).body).run;
    assert.equal(eco.profile, 'eco');
    await waitUntil(async () => (await getRun(eco.id)).status !== 'running', 15000);
    const seen = JSON.parse(await readFile(argvFile, 'utf8'));
    assert.equal(seen.profile, 'eco');
    assert.equal(seen.argv[seen.argv.indexOf('--model') + 1], 'haiku');
    assert.equal(seen.argv[seen.argv.indexOf('--allowedTools') + 1], 'mcp__echoflow__desktop,mcp__echoflow__target_act');

    for (const goal of ['a1', 'a2']) {
      const r = JSON.parse((await post({ goal, harness: 'agy', profile: 'balanced' })).body).run;
      await waitUntil(async () => (await getRun(r.id)).status === 'completed', 5000);
    }
    assert.equal(hosts.length, 1, 'one shared host');
    assert.equal(calls.length, 2);
    assert.equal(calls[0].acpHost, calls[1].acpHost);
    assert.equal(calls[0].acpServerName, ACP_SERVER_NAME);
    assert.equal(calls[1].acpServerName, `${ACP_SERVER_NAME}-2`);
    assert.equal(calls[1].profile, 'balanced');
    const hangId = JSON.parse((await post({ goal: 'hang', harness: 'agy' })).body).run.id;
    assert.equal((await getRun(hangId)).status, 'running');
    assert.equal(calls.at(-1).goal, 'hang');
    const stopped = await rawHttp({ port: app.port, path: `/api/runs/${hangId}/stop?token=${app.token}`, method: 'POST', headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(stopped.statusCode, 200);
    assert.equal(hosts[0].cancelled, 1, 'stop cancels the active ACP prompt');
    assert.equal(hosts[0].closed, 0, 'a cooperative cancel keeps the host warm');
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
  assert.equal(hosts[0].closed, 1, 'app.close() closes the warm host');
});

test('criterion decomposition, ambiguity warnings, synchronous unverified replay guard, repair endpoint and codex fallback', async () => {
  const proposal = proposeGoalCriterion({
    goal: 'Abra o google, pesquise por jogo da agua e do fogo e passe pela primeira página',
    mode: 'desktop',
    monitor: 0,
  });
  assert.match(proposal.criterion, /monitor 0/);
  assert.ok(Array.isArray(proposal.stages) && proposal.stages.length >= 3);
  assert.ok(Array.isArray(proposal.warnings) && proposal.warnings.length >= 1);
  assert.ok(!proposal.warnings.some(w => /teclas discretas/i.test(w)));
  assert.doesNotMatch(proposal.criterion, /com estado visual final na tela comprova/i);

  const codexPrompt = buildFreeformPrompt({
    harness: 'codex',
    mode: 'desktop',
    goal: proposal.goal,
    criterion: proposal.criterion,
    monitor: 0,
    profile: 'balanced',
    allowSteps: true,
  });
  assert.doesNotMatch(codexPrompt, /[^.]\.\.(?!\.)/);
  assert.match(codexPrompt, /PageDown/i);
  assert.match(codexPrompt, /do not stop on the initial search results/i);

  const dir = await mkdtemp(join(tmpdir(), 'echoflow-app-verify-'));
  const runsDir = join(dir, 'runs');
  const tasksDir = join(dir, 'tasks');
  await mkdir(runsDir, { recursive: true });
  await mkdir(tasksDir, { recursive: true });

  const pngBytes = makeTinyPng(10, 120, 200);
  const legacyTask = {
    version: '1.0',
    name: 'legacy-unverified',
    goal: 'Clicar sem precondicao',
    tool: 'desktop',
    start: { platform: process.platform, notes: 'Legacy' },
    steps: [
      { args: { action: 'open', monitor: 0 }, expect: { ok: true } },
      { args: { action: 'click', x: 5, y: 5 }, expect: { ok: true } },
      { args: { action: 'stop' }, expect: { ok: true } },
    ],
    done: { criterion: 'Click completed', check: { type: 'desktop_hash' }, confirmed: true },
    history: [{ timestamp: new Date().toISOString(), event: 'recorded', tool: 'desktop', stepsCount: 3 }],
  };
  await writeFile(join(tasksDir, 'legacy-unverified.json'), JSON.stringify(legacyTask, null, 2));
  await mkdir(join(tasksDir, 'legacy-unverified.assets'), { recursive: true });
  await writeFile(join(tasksDir, 'legacy-unverified.assets', 'step-000.png'), pngBytes);
  await writeFile(join(tasksDir, 'legacy-unverified.assets', 'step-001.png'), pngBytes);

  const replayCalls = [];
  const app = createAppServer({
    port: 0,
    runsDir,
    tasksDir,
    listMonitors: async () => ({ monitors: [{ id: 0, primary: true }], source: 'mock' }),
    onDesktopStop: async () => ({ ok: true, called: true }),
    replayTask: async (_task, opts) => {
      replayCalls.push(opts);
      return { ok: true, mode: 'replay', stepsExecuted: 3, fallbackUsed: false, unverified: Boolean(opts.allowUnverified) };
    },
  });
  try {
    await app.start();
    // Invalid fallback -> 400 (never silently discarded)
    const badFb = await rawHttp({
      port: app.port,
      path: `/api/tasks/legacy-unverified/replay?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmed: true, fallback: 'invalid-engine' }),
    });
    assert.equal(badFb.statusCode, 400);

    // Unverified task without allowUnverified -> 400 synchronously, zero orphan replay-* dirs
    const blocked = await rawHttp({
      port: app.port,
      path: `/api/tasks/legacy-unverified/replay?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmed: true, fallback: 'codex' }),
    });
    assert.equal(blocked.statusCode, 400);
    assert.equal(replayCalls.length, 0);
    assert.equal((await import('node:fs/promises').then(m => m.readdir(runsDir))).length, 0, 'no empty replay-* folder allocated');

    // Explicit allowUnverified + codex fallback -> 202
    const allowed = await rawHttp({
      port: app.port,
      path: `/api/tasks/legacy-unverified/replay?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmed: true, fallback: 'codex', allowUnverified: true }),
    });
    assert.equal(allowed.statusCode, 202);
    const runId = JSON.parse(allowed.body).run.id;
    await waitUntil(() => app.getRun(runId)?.status === 'completed');
    assert.equal(replayCalls[0].fallback, 'codex');
    assert.equal(replayCalls[0].allowUnverified, true);

    // Repair verification from .assets/ unlocks strict replay without allowUnverified
    const repairRes = await rawHttp({
      port: app.port,
      path: `/api/tasks/legacy-unverified/repair?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(repairRes.statusCode, 200);
    const repairedBody = JSON.parse(repairRes.body);
    assert.equal(repairedBody.verification.canReplayStrict, true);
    assert.equal(repairedBody.repairedPreconditions, 1);

    const strictReplay = await rawHttp({
      port: app.port,
      path: `/api/tasks/legacy-unverified/replay?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmed: true, fallback: 'codex' }),
    });
    assert.equal(strictReplay.statusCode, 202);
    const strictId = JSON.parse(strictReplay.body).run.id;
    await waitUntil(() => app.getRun(strictId)?.status === 'completed');

    // Stopping an active replay aborts its AbortSignal cleanly before settling.
    let signalAborted = false;
    const stopApp = createAppServer({
      port: 0,
      runsDir: join(dir, 'stop-runs'),
      tasksDir,
      listMonitors: async () => ({ monitors: [{ id: 0, primary: true }], source: 'mock' }),
      onDesktopStop: async () => ({ ok: true, called: true }),
      replayTask: async (_task, opts) => {
        await new Promise(resolveWait => {
          opts.signal.addEventListener('abort', () => {
            signalAborted = true;
            resolveWait();
          }, { once: true });
        });
        return { ok: false, aborted: true, mode: 'replay', stepsExecuted: 0, fallbackUsed: false };
      },
    });
    try {
      await stopApp.start();
      const started = await rawHttp({
        port: stopApp.port,
        path: `/api/tasks/legacy-unverified/replay?token=${stopApp.token}`,
        method: 'POST',
        headers: { Host: `127.0.0.1:${stopApp.port}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed: true }),
      });
      assert.equal(started.statusCode, 202);
      const activeId = JSON.parse(started.body).run.id;
      const stopRes = await rawHttp({
        port: stopApp.port,
        path: `/api/runs/${activeId}/stop?token=${stopApp.token}`,
        method: 'POST',
        headers: { Host: `127.0.0.1:${stopApp.port}`, 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert.equal(stopRes.statusCode, 200);
      assert.equal(signalAborted, true);
      assert.equal(stopApp.getRun(activeId)?.status, 'stopped');
    } finally {
      await stopApp.close();
    }
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('POST /api/preflight/reset-permissions removes saved portal and recorder restore tokens behind auth', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-reset-perms-'));
  const portalToken = join(dir, 'portal-restore-token');
  const recorderToken = join(dir, 'recorder-restore-token');
  await writeFile(portalToken, 'tok-portal-123');
  await writeFile(recorderToken, 'tok-rec-456');

  const app = createAppServer({
    port: 0,
    runsDir: join(dir, 'runs'),
    tasksDir: join(dir, 'tasks'),
    skipAutoEnv: true,
    harnessEnv: {
      ECHOFLOW_PORTAL_TOKEN_FILE: portalToken,
      ECHOFLOW_RECORDER_TOKEN_FILE: recorderToken,
    },
    preflight: async () => ({ platform: 'linux', ready: true, harnesses: {}, desktop: { globalSpaceReady: true } }),
  });

  try {
    await app.start();
    const res = await rawHttp({
      port: app.port,
      path: `/api/preflight/reset-permissions?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.ok, true);
    assert.deepEqual(body.cleared.sort(), ['portal-restore-token', 'recorder-restore-token']);
    const [pExists, rExists] = await Promise.all([
      readFile(portalToken).then(() => true, () => false),
      readFile(recorderToken).then(() => true, () => false),
    ]);
    assert.equal(pExists, false);
    assert.equal(rExists, false);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
