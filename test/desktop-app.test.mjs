import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyAppConfigToEnv,
  augmentProcessPath,
  findAppBrowser,
  getStandardPathDirs,
  isBuildStale,
  loadAppConfig,
  saveAppConfig,
} from '../app/env-setup.mjs';
import { createAppServer } from '../app/server.mjs';
import { parseDesktopArgs } from '../app/desktop.mjs';
import {
  pickWhereMatch,
  resolveAgyBinary,
  resolveClaudeBinary,
} from '../scripts/claude-desktop-autonomous.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));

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

test('getStandardPathDirs and augmentProcessPath handle win32 Path case-insensitively and linux nvm ordering', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-path-'));
  try {
    const fakeHome = join(dir, 'home');
    const nvmV18 = join(fakeHome, '.nvm', 'versions', 'node', 'v18.19.0', 'bin');
    const nvmV24 = join(fakeHome, '.nvm', 'versions', 'node', 'v24.19.0', 'bin');
    const nvmV20 = join(fakeHome, '.nvm', 'versions', 'node', 'v20.11.1', 'bin');
    await mkdir(nvmV18, { recursive: true });
    await mkdir(nvmV24, { recursive: true });
    await mkdir(nvmV20, { recursive: true });

    const linuxDirs = getStandardPathDirs({
      platform: 'linux',
      homeDir: fakeHome,
      repoRoot: dir,
      execPath: '/usr/bin/node',
    });
    const idx24 = linuxDirs.indexOf(nvmV24);
    const idx20 = linuxDirs.indexOf(nvmV20);
    const idx18 = linuxDirs.indexOf(nvmV18);
    assert.ok(idx24 >= 0 && idx20 > idx24 && idx18 > idx20, 'nvm versions must sort descending');

    const localBin = join(fakeHome, '.local', 'bin');
    await mkdir(localBin, { recursive: true });
    const winEnv = {
      Path: `C:\\Windows\\System32;${localBin.toUpperCase()}`,
      APPDATA: join(dir, 'appdata'),
      LOCALAPPDATA: join(dir, 'localappdata'),
    };
    const toolsBin = resolve(dir, 'artifacts/tools/node_modules/.bin');
    await mkdir(toolsBin, { recursive: true });

    const aug = augmentProcessPath({
      env: winEnv,
      homeDir: fakeHome,
      platform: 'win32',
      repoRoot: dir,
      execPath: 'C:\\Program Files\\nodejs\\node.exe',
      existsSyncFn: p => [localBin, toolsBin].some(x => x.toLowerCase() === p.toLowerCase()),
    });
    assert.equal(aug.pathKey, 'Path');
    assert.equal(winEnv.PATH, undefined, 'must not create duplicate PATH key when Path exists');
    const parts = winEnv.Path.split(';');
    assert.equal(parts.filter(p => p.toLowerCase() === localBin.toLowerCase()).length, 1, 'dedupes case-insensitively on win32');
    assert.ok(parts.includes(toolsBin));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('loadAppConfig, saveAppConfig, and applyAppConfigToEnv persist and clear cleanly', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-cfg-'));
  const cfgPath = join(dir, 'artifacts', 'app-config.json');
  try {
    assert.deepEqual(loadAppConfig(cfgPath), {});

    const saved = await saveAppConfig(cfgPath, {
      claudeBin: '  /usr/local/bin/claude  ',
      ollamaUrl: 'http://127.0.0.1:11434',
      localVlmModel: 'lfm3-vl',
      extraPathDirs: ['/opt/custom/bin', ''],
    });
    assert.equal(saved.claudeBin, '/usr/local/bin/claude');
    assert.deepEqual(saved.extraPathDirs, ['/opt/custom/bin']);
    assert.deepEqual(loadAppConfig(cfgPath), saved);

    const env = {};
    applyAppConfigToEnv(saved, env);
    assert.equal(env.ECHOFLOW_CLAUDE_BIN, '/usr/local/bin/claude');
    assert.equal(env.ECHOFLOW_OLLAMA_URL, 'http://127.0.0.1:11434');
    assert.equal(env.ECHOFLOW_LOCAL_VLM_MODEL, 'lfm3-vl');

    const updated = await saveAppConfig(cfgPath, { claudeBin: '' });
    assert.equal('claudeBin' in updated, false);
    applyAppConfigToEnv(updated, env, { clearUnset: true });
    assert.equal('ECHOFLOW_CLAUDE_BIN' in env, false);
    assert.equal(env.ECHOFLOW_OLLAMA_URL, 'http://127.0.0.1:11434');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('findAppBrowser picks Edge/Chrome/Brave/Playwright across mocked win32 and linux filesystems', async () => {
  const edgeWin = await findAppBrowser({
    platform: 'win32',
    env: { ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' },
    existsSyncFn: p => p.endsWith('msedge.exe') && p.includes('(x86)'),
    playwrightExecutablePath: null,
  });
  assert.equal(edgeWin?.name, 'Microsoft Edge');

  const pwFallback = await findAppBrowser({
    platform: 'win32',
    env: {},
    existsSyncFn: p => p === 'C:\\pw\\chrome.exe',
    playwrightExecutablePath: 'C:\\pw\\chrome.exe',
  });
  assert.equal(pwFallback?.name, 'Chromium (Playwright)');
  assert.equal(pwFallback?.command, 'C:\\pw\\chrome.exe');

  const linuxBrowser = await findAppBrowser({
    platform: 'linux',
    env: { PATH: '/usr/bin:/bin' },
    existsSyncFn: p => p === '/usr/bin/chromium',
    playwrightExecutablePath: null,
  });
  assert.equal(linuxBrowser?.name, 'Chromium');
  assert.equal(linuxBrowser?.command, '/usr/bin/chromium');
});

test('pickWhereMatch prefers .exe/.cmd on win32 and resolveClaudeBinary/resolveAgyBinary check artifacts/tools and standard dirs', async () => {
  assert.equal(
    pickWhereMatch('C:\\Users\\u\\AppData\\Roaming\\npm\\claude\r\nC:\\Users\\u\\AppData\\Roaming\\npm\\claude.cmd\r\n', 'win32'),
    'C:\\Users\\u\\AppData\\Roaming\\npm\\claude.cmd',
  );
  assert.equal(
    pickWhereMatch('C:\\bin\\tool.cmd\r\nC:\\bin\\tool.exe\r\n', 'win32'),
    'C:\\bin\\tool.exe',
  );
  assert.equal(pickWhereMatch('/usr/local/bin/claude\n/usr/bin/claude\n', 'linux'), '/usr/local/bin/claude');

  const dir = await mkdtemp(join(tmpdir(), 'echoflow-bins-'));
  try {
    const toolsDir = join(dir, 'tools');
    const toolsBin = join(toolsDir, 'node_modules', '.bin');
    await mkdir(toolsBin, { recursive: true });
    const fakeClaude = join(toolsBin, 'claude');
    await writeFile(fakeClaude, '#!/bin/sh\n');
    assert.deepEqual(
      resolveClaudeBinary({ env: { PATH: '' }, homeDir: join(dir, 'empty-home'), platform: 'linux', toolsDir }),
      { command: fakeClaude, prefixArgs: [] },
    );

    const fakeHome = join(dir, 'home');
    const agyDir = join(fakeHome, '.gemini', 'antigravity', 'bin');
    await mkdir(agyDir, { recursive: true });
    const fakeAgy = join(agyDir, 'agy');
    await writeFile(fakeAgy, '#!/bin/sh\n');
    assert.deepEqual(
      resolveAgyBinary({ env: { PATH: '' }, homeDir: fakeHome, platform: 'linux', toolsDir }),
      { command: fakeAgy, prefixArgs: [] },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('preflight, config, install, favicon.svg, JPEG screenshots, and local Ollama runs work behind token auth', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-app-pf-'));
  const configPath = join(dir, 'app-config.json');
  const validBin = join(dir, 'fake-claude.mjs');
  await writeFile(validBin, 'console.log("ok");\n', 'utf8');

  const installedTargets = [];
  let localAborted = false;

  const app = createAppServer({
    port: 0,
    runsDir: join(dir, 'runs'),
    tasksDir: join(dir, 'tasks'),
    configPath,
    skipAutoEnv: true,
    listMonitors: async () => ({ monitors: [{ id: 0, primary: true }], source: 'mock' }),
    onDesktopStop: async () => ({ ok: true, called: true }),
    preflight: async ({ env, configPath: cp }) => ({
      ready: Boolean(env.ECHOFLOW_CLAUDE_BIN),
      recommendedHarness: env.ECHOFLOW_CLAUDE_BIN ? 'claude' : null,
      config: loadAppConfig(cp),
      harnesses: {
        claude: { available: Boolean(env.ECHOFLOW_CLAUDE_BIN), path: env.ECHOFLOW_CLAUDE_BIN ?? null },
        agy: { available: false, path: null },
        local: { available: true, model: 'lfm3-vl' },
      },
    }),
    installTool: async ({ target }) => {
      installedTargets.push(target);
      return { ok: true, target, output: `mock installed ${target}` };
    },
    runFast: async ({ goal, signal }) => {
      if (goal === 'wait-abort') {
        await new Promise((_, reject) => {
          signal.addEventListener('abort', () => {
            localAborted = true;
            reject(new Error('Aborted'));
          }, { once: true });
        });
      }
      return { status: 'completed', summary: 'Done local', steps: 1 };
    },
  });

  try {
    await app.start();

    // Unauthenticated requests to new routes -> 401
    assert.equal((await rawHttp({ port: app.port, path: '/favicon.svg' })).statusCode, 401);
    assert.equal((await rawHttp({ port: app.port, path: '/api/preflight' })).statusCode, 401);
    assert.equal((await rawHttp({ port: app.port, path: '/api/preflight/config', method: 'POST', body: '{}' })).statusCode, 401);
    assert.equal((await rawHttp({ port: app.port, path: '/api/preflight/install', method: 'POST', body: '{}' })).statusCode, 401);

    // Authenticated /favicon.svg -> 200 image/svg+xml
    const svgRes = await rawHttp({ port: app.port, path: `/favicon.svg?token=${app.token}` });
    assert.equal(svgRes.statusCode, 200);
    assert.match(String(svgRes.headers['content-type']), /image\/svg\+xml/);

    // GET /api/preflight
    const pfRes = await rawHttp({ port: app.port, path: `/api/preflight?token=${app.token}` });
    assert.equal(pfRes.statusCode, 200);
    assert.equal(JSON.parse(pfRes.body).ready, false);

    // POST /api/preflight/config rejects missing binary path and invalid Ollama URL
    const badPathRes = await rawHttp({
      port: app.port,
      path: `/api/preflight/config?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ claudeBin: join(dir, 'does-not-exist') }),
    });
    assert.equal(badPathRes.statusCode, 400);

    const badUrlRes = await rawHttp({
      port: app.port,
      path: `/api/preflight/config?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ollamaUrl: 'ftp://invalid.local' }),
    });
    assert.equal(badUrlRes.statusCode, 400);

    // POST /api/preflight/config saves valid config & updates preflight
    const okCfgRes = await rawHttp({
      port: app.port,
      path: `/api/preflight/config?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ claudeBin: validBin, ollamaUrl: 'http://127.0.0.1:11434' }),
    });
    assert.equal(okCfgRes.statusCode, 200);
    const okCfgBody = JSON.parse(okCfgRes.body);
    assert.equal(okCfgBody.config.claudeBin, validBin);
    assert.equal(loadAppConfig(configPath).claudeBin, validBin);

    // POST /api/preflight/install rejects non-allowlisted target and runs allowlisted target
    const badInstRes = await rawHttp({
      port: app.port,
      path: `/api/preflight/install?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'evil-pkg' }),
    });
    assert.equal(badInstRes.statusCode, 400);

    const okInstRes = await rawHttp({
      port: app.port,
      path: `/api/preflight/install?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'claude' }),
    });
    assert.equal(okInstRes.statusCode, 200);
    assert.deepEqual(installedTargets, ['claude']);

    // JPEG screenshot serving (eco / balanced profile captures)
    const jpegAudit = join(dir, 'jpeg-audit');
    await mkdir(jpegAudit, { recursive: true });
    await writeFile(join(jpegAudit, '001-open.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    app.attachRun({ id: 'jpeg-run', status: 'completed', mode: 'desktop', auditDir: jpegAudit, goal: 'JPEG test' });
    const jpgRes = await rawHttp({ port: app.port, path: `/api/runs/jpeg-run/screenshots/001-open.jpg?token=${app.token}` });
    assert.equal(jpgRes.statusCode, 200);
    assert.equal(jpgRes.headers['content-type'], 'image/jpeg');

    // Local Ollama run rejects browser mode (400)
    const localBrowserRes = await rawHttp({
      port: app.port,
      path: `/api/runs?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ goal: 'Test', criterion: 'Done', criterionConfirmed: true, harness: 'local', mode: 'browser' }),
    });
    assert.equal(localBrowserRes.statusCode, 400);

    // Local Ollama run starts in desktop mode and stop aborts it
    const localStartRes = await rawHttp({
      port: app.port,
      path: `/api/runs?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ goal: 'wait-abort', criterion: 'Done', criterionConfirmed: true, harness: 'local', mode: 'desktop', monitor: 0 }),
    });
    assert.equal(localStartRes.statusCode, 201);
    const localRunId = JSON.parse(localStartRes.body).run.id;
    const stopRes = await rawHttp({
      port: app.port,
      path: `/api/runs/${localRunId}/stop?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}` },
    });
    assert.equal(stopRes.statusCode, 200);
    assert.equal(localAborted, true);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('app/desktop.mjs parses args and starts in --no-window --no-bootstrap mode on ephemeral port', async () => {
  const parsed = parseDesktopArgs(['--port', '4331', '--no-window', '--no-bootstrap', '--print-url']);
  assert.deepEqual(parsed, { port: 4331, noWindow: true, noBootstrap: true, printUrl: true });
  assert.throws(() => parseDesktopArgs(['--port', 'not-a-number']));
  assert.equal(isBuildStale(REPO_ROOT), false);

  const child = spawn(process.execPath, [resolve(REPO_ROOT, 'app/desktop.mjs'), '--no-window', '--no-bootstrap', '--port', '0'], {
    cwd: REPO_ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => { stdout += String(chunk); });
  child.stderr.on('data', chunk => { stderr += String(chunk); });

  try {
    const match = await new Promise((resolveMatch, rejectMatch) => {
      const deadline = setTimeout(() => rejectMatch(new Error(`Timed out waiting for URL. stdout=${stdout} stderr=${stderr}`)), 10000);
      const check = () => {
        const m = stdout.match(/http:\/\/127\.0\.0\.1:(\d+)\/\?token=([a-f0-9]+)/);
        if (m) {
          clearTimeout(deadline);
          resolveMatch(m);
        }
      };
      child.stdout.on('data', check);
      child.once('exit', code => {
        clearTimeout(deadline);
        rejectMatch(new Error(`desktop.mjs exited early (${code}). stdout=${stdout} stderr=${stderr}`));
      });
    });

    const port = Number.parseInt(match[1], 10);
    const tok = match[2];
    const health = await rawHttp({ port, path: `/api/health?token=${tok}` });
    assert.equal(health.statusCode, 200);
    assert.equal(JSON.parse(health.body).ok, true);
  } finally {
    child.kill('SIGTERM');
    await new Promise(r => child.once('close', r));
  }
});

test('cross-platform launcher files exist, shell scripts use LF line endings, and installers pass syntax checks', async () => {
  const iconSvg = await readFile(resolve(REPO_ROOT, 'app/icon.svg'), 'utf8');
  assert.match(iconSvg, /<svg/);

  const cmd = await readFile(resolve(REPO_ROOT, 'EchoFlow.cmd'), 'utf8');
  assert.match(cmd, /app\\desktop\.mjs/);

  const vbs = await readFile(resolve(REPO_ROOT, 'EchoFlow.vbs'), 'utf8');
  assert.match(vbs, /app\\desktop\.mjs/);

  for (const shRel of ['EchoFlow.sh', 'scripts/install.sh']) {
    const content = await readFile(resolve(REPO_ROOT, shRel), 'utf8');
    assert.equal(content.includes('\r'), false, `${shRel} must use LF line endings only`);
    if (process.platform !== 'win32') {
      execFileSync('bash', ['-n', resolve(REPO_ROOT, shRel)], { stdio: 'pipe' });
    }
  }

  if (process.platform === 'win32') {
    const ps1Path = resolve(REPO_ROOT, 'scripts/install.ps1');
    const parseCmd = `$e=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('${ps1Path.replace(/'/g, "''")}',[ref]$null,[ref]$e);if($e.Count -gt 0){$e|Out-String|Write-Error;exit 1}`;
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', parseCmd], { stdio: 'pipe', windowsHide: true });
  }
});
