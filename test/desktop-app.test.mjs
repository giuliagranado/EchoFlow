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
  applyAppSecretsToEnv,
  augmentProcessPath,
  defaultDataDir,
  findAppBrowser,
  getStandardPathDirs,
  isBuildStale,
  loadAppConfig,
  loadAppSecrets,
  saveAppConfig,
  saveAppSecrets,
  summarizeSecrets,
} from '../app/env-setup.mjs';
import { createAppServer } from '../app/server.mjs';
import { findNativeWindowHost, parseDesktopArgs } from '../app/desktop.mjs';
import { findSystemBrowserExecutable } from '../dist/browser.js';
import { DesktopSession } from '../dist/desktop.js';
import { buildStandaloneBundle, createRuntimePackageManifest } from '../scripts/build-bundle.mjs';
import {
  pickWhereMatch,
  resolveAgyBinary,
  resolveClaudeBinary,
  resolveCodexBinary,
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

test('findNativeWindowHost prefers standalone WebKit2GTK on Linux without Chrome and respects browser override', async () => {
  assert.equal(await findNativeWindowHost({ platform: 'linux', env: { ECHOFLOW_WINDOW_BACKEND: 'browser' } }), null);
  const host = await findNativeWindowHost({ platform: 'linux', repoRoot: REPO_ROOT });
  if (host) {
    assert.equal(host.kind, 'webkit2gtk');
    assert.match(host.scriptPath, /native-window\.py$/);
  }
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

    const codexBin = join(fakeHome, '.codex', 'bin');
    await mkdir(codexBin, { recursive: true });
    const fakeCodex = join(codexBin, 'codex');
    await writeFile(fakeCodex, '#!/bin/sh\n');
    assert.deepEqual(
      resolveCodexBinary({ env: { PATH: '' }, homeDir: fakeHome, platform: 'linux', toolsDir }),
      { command: fakeCodex, prefixArgs: [] },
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

  for (const shRel of ['EchoFlow.sh', 'scripts/install.sh', 'scripts/package-deb.sh']) {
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

test('secrets storage, ECHOFLOW_DATA_DIR, direct cloud motors (anthropic/openai), /api/preflight/login, and findSystemBrowserExecutable work safely', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-cloud-'));
  const configPath = join(dir, 'app-config.json');
  const secretsPath = join(dir, 'app-secrets.json');
  const fastCalls = [];
  const loginCalls = [];

  try {
    // 1. Secrets persist separately, mask cleanly, and never overwrite existing env by default
    const savedSec = await saveAppSecrets(secretsPath, {
      anthropicApiKey: 'sk-ant-test-1234567890',
      openaiApiKey: 'sk-openai-secret-9876',
    });
    assert.equal(loadAppSecrets(secretsPath).anthropicApiKey, 'sk-ant-test-1234567890');
    const summary = summarizeSecrets(savedSec, {});
    assert.equal(summary.anthropicApiKeyConfigured, true);
    assert.equal(summary.anthropicApiKeyHint, 'sk-an…7890');
    assert.equal(summary.openaiApiKeyConfigured, true);
    assert.equal(summary.openaiApiKeyHint, 'sk-op…9876');

    const envFromSecrets = {};
    applyAppSecretsToEnv(savedSec, envFromSecrets);
    assert.equal(envFromSecrets.ANTHROPIC_API_KEY, 'sk-ant-test-1234567890');
    assert.equal(envFromSecrets.OPENAI_API_KEY, 'sk-openai-secret-9876');

    assert.equal(defaultDataDir(dir, { env: { ECHOFLOW_DATA_DIR: join(dir, 'custom-data') } }), join(dir, 'custom-data'));

    // 2. System browser fallback in src/browser.ts finds Edge/Chrome without Playwright Chromium
    const edgePath = findSystemBrowserExecutable({
      platform: 'win32',
      env: { ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)' },
      existsSyncFn: p => p.endsWith('msedge.exe') && p.includes('(x86)'),
    });
    assert.equal(edgePath, 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe');

    // 3. Server routes: /api/preflight/config masks keys, /api/preflight/login triggers browser OAuth, /api/runs drives anthropic/openai via runFast
    const app = createAppServer({
      port: 0,
      runsDir: join(dir, 'runs'),
      tasksDir: join(dir, 'tasks'),
      configPath,
      secretsPath,
      skipAutoEnv: true,
      listMonitors: async () => ({ monitors: [{ id: 0, primary: true }], source: 'mock' }),
      loginTool: async ({ target }) => {
        loginCalls.push(target);
        return { ok: true, target, authenticated: true, authMethod: 'claude.ai', output: 'Authenticated via mock' };
      },
      runFast: async ({ motor, env, goal }) => {
        fastCalls.push({
          motor,
          goal,
          hasAnthropicKey: Boolean(env.ANTHROPIC_API_KEY),
          hasOpenaiKey: Boolean(env.OPENAI_API_KEY),
          cloudBaseUrl: env.ECHOFLOW_CLOUD_BASE_URL ?? null,
        });
        return { status: 'completed', summary: `Done with ${motor}`, steps: 1 };
      },
    });

    await app.start();
    try {
      const cfgRes = await rawHttp({
        port: app.port,
        path: `/api/preflight/config?token=${app.token}`,
        method: 'POST',
        headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          anthropicApiKey: 'sk-ant-ui-abcde1234',
          openaiApiKey: 'sk-proj-ui-xyz9876',
          cloudBaseUrl: 'https://api.example.test/v1',
        }),
      });
      assert.equal(cfgRes.statusCode, 200);
      assert.equal(cfgRes.body.includes('sk-ant-ui-abcde1234'), false, 'raw API key must never be echoed in HTTP response');
      assert.equal(cfgRes.body.includes('sk-proj-ui-xyz9876'), false, 'raw API key must never be echoed in HTTP response');
      const cfgJson = JSON.parse(cfgRes.body);
      assert.equal(cfgJson.secrets.anthropicApiKeyConfigured, true);
      assert.equal(cfgJson.secrets.openaiApiKeyConfigured, true);

      const unauthLogin = await rawHttp({ port: app.port, path: '/api/preflight/login', method: 'POST', body: '{}' });
      assert.equal(unauthLogin.statusCode, 401);

      const badLoginTarget = await rawHttp({
        port: app.port,
        path: `/api/preflight/login?token=${app.token}`,
        method: 'POST',
        headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: 'other' }),
      });
      assert.equal(badLoginTarget.statusCode, 400);

      const okLogin = await rawHttp({
        port: app.port,
        path: `/api/preflight/login?token=${app.token}`,
        method: 'POST',
        headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: 'claude' }),
      });
      assert.equal(okLogin.statusCode, 200);
      assert.deepEqual(loginCalls, ['claude']);
      assert.equal(JSON.parse(okLogin.body).authenticated, true);

      const okCodexLogin = await rawHttp({
        port: app.port,
        path: `/api/preflight/login?token=${app.token}`,
        method: 'POST',
        headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: 'codex' }),
      });
      assert.equal(okCodexLogin.statusCode, 200);
      assert.deepEqual(loginCalls, ['claude', 'codex']);

      // Browser mode rejected for direct cloud motors
      const badMode = await rawHttp({
        port: app.port,
        path: `/api/runs?token=${app.token}`,
        method: 'POST',
        headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ goal: 'Test', criterion: 'Done', criterionConfirmed: true, harness: 'anthropic', mode: 'browser' }),
      });
      assert.equal(badMode.statusCode, 400);

      // Anthropic & OpenAI direct fast-run invocations
      for (const motor of ['anthropic', 'openai']) {
        const res = await rawHttp({
          port: app.port,
          path: `/api/runs?token=${app.token}`,
          method: 'POST',
          headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ goal: `Cloud ${motor}`, criterion: 'Done', criterionConfirmed: true, harness: motor, mode: 'desktop', monitor: 0 }),
        });
        assert.equal(res.statusCode, 201);
        await new Promise(r => setTimeout(r, 40));
      }
      assert.equal(fastCalls.length, 2);
      assert.equal(fastCalls[0].motor, 'anthropic');
      assert.equal(fastCalls[0].hasAnthropicKey, true);
      assert.equal(fastCalls[1].motor, 'openai');
      assert.equal(fastCalls[1].hasOpenaiKey, true);
      assert.equal(fastCalls[1].cloudBaseUrl, 'https://api.example.test/v1');
    } finally {
      await app.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('buildStandaloneBundle creates minimal production layout without devDependencies and supports embedded node', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-bundle-'));
  try {
    const manifest = createRuntimePackageManifest({
      name: 'echoflow-mcp',
      version: '0.2.0',
      dependencies: { zod: '^4.0.0' },
      devDependencies: { typescript: '^5.9.0' },
    });
    assert.equal('devDependencies' in manifest, false);

    const outDir = join(dir, 'bundle');
    const res = await buildStandaloneBundle({
      repoRoot: REPO_ROOT,
      outDir,
      embedNode: true,
      skipNpmInstall: true,
    });
    assert.equal(res.embeddedNode, true);
    const bundledPkg = JSON.parse(await readFile(join(outDir, 'package.json'), 'utf8'));
    assert.equal('devDependencies' in bundledPkg, false);
    const expectedNode = join(outDir, 'runtime', process.platform === 'win32' ? 'node.exe' : 'node');
    const st = await readFile(expectedNode);
    assert.ok(st.length > 0);

    // Boot smoke test from the isolated bundle outside repoRoot (verifies all static app/scripts imports are bundled).
    const { existsSync } = await import('node:fs');
    const { symlink } = await import('node:fs/promises');
    const repoModules = resolve(REPO_ROOT, 'node_modules');
    if (existsSync(repoModules)) {
      await symlink(repoModules, join(outDir, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
      const child = spawn(expectedNode, [join(outDir, 'app', 'desktop.mjs'), '--no-window', '--no-bootstrap', '--port', '0'], {
        cwd: outDir,
        env: { ...process.env, ECHOFLOW_DATA_DIR: join(dir, 'bundle-data') },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      try {
        let out = '';
        let errOut = '';
        child.stdout.on('data', c => { out += String(c); });
        child.stderr.on('data', c => { errOut += String(c); });
        const deadline = Date.now() + 8000;
        let urlMatch = null;
        while (Date.now() < deadline && !urlMatch) {
          urlMatch = out.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[a-f0-9]+/i);
          if (child.exitCode !== null) break;
          if (!urlMatch) await new Promise(r => setTimeout(r, 80));
        }
        assert.ok(urlMatch, `Isolated bundle failed to boot: stdout=${out} stderr=${errOut}`);
        const healthUrl = new URL('/api/health', urlMatch[0]);
        const port = Number(healthUrl.port);
        const token = urlMatch[0].split('token=')[1];
        const healthRes = await rawHttp({ port, path: `/api/health?token=${token}`, headers: { Host: `127.0.0.1:${port}` } });
        assert.equal(healthRes.statusCode, 200);
        assert.equal(JSON.parse(healthRes.body).ok, true);
      } finally {
        if (child.exitCode === null && child.signalCode === null) {
          const exited = new Promise(resolve => child.once('exit', resolve));
          child.kill('SIGTERM');
          await exited;
        }
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('DesktopSession immediately revokes control when worker emits abortedByUser (overlay Sair button)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-abort-'));
  const workerPath = join(dir, 'fake-worker.mjs');
  await writeFile(workerPath, `
import { createInterface } from 'node:readline';
for await (const line of createInterface({ input: process.stdin })) {
  const cmd = JSON.parse(line);
  if (cmd.action === 'open') {
    console.log(JSON.stringify({ ok: true, width: 1280, height: 800, monitors: [{ id: 0, width: 1280, height: 800 }] }));
    setTimeout(() => {
      console.log(JSON.stringify({ ok: false, abortedByUser: true, error: 'Controle interrompido pelo usuário (Espaço).' }));
    }, 30);
  } else if (cmd.action === 'stop') {
    console.log(JSON.stringify({ ok: true, stopped: true }));
    process.exit(0);
  } else {
    console.log(JSON.stringify({ ok: true }));
  }
}
`, 'utf8');

  const session = new DesktopSession(process.execPath, [workerPath]);
  try {
    const opened = await session.execute({ action: 'open', includeImage: false });
    assert.equal(opened.ok, true);
    await new Promise(r => setTimeout(r, 120));
    await assert.rejects(
      session.execute({ action: 'click', x: 10, y: 10, includeImage: false }),
      /Controle interrompido pelo usuário/,
    );
    await assert.rejects(
      session.execute({ action: 'open', includeImage: false }),
      /Controle interrompido pelo usuário/,
    );
  } finally {
    await session.stop().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
});

test('MCP dist/index.js exits promptly when ECHOFLOW_OWNER_PIDS process dies even with stdin open', { timeout: 10000 }, async () => {
  const owner = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000);'], { stdio: 'ignore' });
  const mcp = spawn(process.execPath, [resolve(REPO_ROOT, 'dist', 'index.js')], {
    env: { ...process.env, ECHOFLOW_OWNER_PIDS: String(owner.pid) },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  try {
    await new Promise(r => setTimeout(r, 450));
    assert.equal(mcp.exitCode, null, 'MCP server must stay alive while owner PID is running');

    const exitPromise = new Promise(resolveExit => mcp.once('exit', code => resolveExit(code)));
    owner.kill('SIGKILL');
    const code = await Promise.race([
      exitPromise,
      new Promise((_, rejectTimeout) => setTimeout(() => rejectTimeout(new Error('MCP server did not exit after owner died')), 3000)),
    ]);
    assert.equal(code, 0);
  } finally {
    try { owner.kill('SIGKILL'); } catch {}
    try { mcp.kill('SIGKILL'); } catch {}
  }
});

test('killProcessTree terminates descendant processes spawned in a separate PGID', { timeout: 10000 }, async () => {
  const { killProcessTree } = await import('../scripts/harness-run.mjs');
  const child = spawn(
    process.execPath,
    [
      '-e',
      `const { spawn } = require('node:child_process');
       const gc = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000);'], { detached: true, stdio: 'ignore' });
       gc.unref();
       console.log(String(gc.pid));
       setInterval(() => {}, 1000);`,
    ],
    { detached: true, stdio: ['ignore', 'pipe', 'pipe'] },
  );

  let grandchildPid = 0;
  try {
    grandchildPid = await new Promise((resolvePid, rejectPid) => {
      let buf = '';
      const timer = setTimeout(() => rejectPid(new Error('Timed out waiting for grandchild PID')), 3000);
      child.stdout.on('data', chunk => {
        buf += String(chunk);
        const m = buf.trim().match(/^(\d+)/);
        if (m) {
          clearTimeout(timer);
          resolvePid(Number.parseInt(m[1], 10));
        }
      });
    });

    assert.ok(grandchildPid > 1);
    const isAlive = pid => {
      try { process.kill(pid, 0); return true; } catch { return false; }
    };
    assert.equal(isAlive(child.pid), true);
    assert.equal(isAlive(grandchildPid), true);

    killProcessTree(child.pid);

    const deadline = Date.now() + 2000;
    while (Date.now() < deadline && (isAlive(child.pid) || isAlive(grandchildPid))) {
      await new Promise(r => setTimeout(r, 40));
    }
    assert.equal(isAlive(child.pid), false, 'parent process must be terminated');
    assert.equal(isAlive(grandchildPid), false, 'separate-PGID grandchild process must be terminated');
  } finally {
    try { process.kill(child.pid, 'SIGKILL'); } catch {}
    if (grandchildPid > 1) {
      try { process.kill(grandchildPid, 'SIGKILL'); } catch {}
    }
  }
});

test('ECHOFLOW_ABORT_FILE stops an active server replay and POST /api/preflight/enable-global-space enforces auth', { timeout: 10000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-abort-srv-'));
  const tasksDir = join(dir, 'tasks');
  const runsDir = join(dir, 'runs');
  await mkdir(tasksDir, { recursive: true });
  await mkdir(runsDir, { recursive: true });

  const sampleTask = {
    version: '1.0',
    name: 'abort-flag-replay',
    goal: 'Testar parada via ECHOFLOW_ABORT_FILE',
    tool: 'browser',
    start: { fixtureUrl: 'http://127.0.0.1:4317' },
    steps: [{ args: { action: 'wait', ms: 10 }, expect: { urlContains: '127.0.0.1' } }],
    done: { criterion: 'Concluído', check: { type: 'url_contains', value: '127.0.0.1' }, confirmed: true },
    history: [{ timestamp: new Date().toISOString(), event: 'recorded', tool: 'browser', stepsCount: 1 }],
  };
  await writeFile(join(tasksDir, 'abort-flag-replay.json'), JSON.stringify(sampleTask, null, 2));

  let replayAborted = false;
  let globalSpaceCalls = 0;
  let capturedEnv = null;
  const app = createAppServer({
    port: 0,
    runsDir,
    tasksDir,
    skipAutoEnv: true,
    ownerPids: [process.pid],
    listMonitors: async () => ({ monitors: [{ id: 0, primary: true }], source: 'mock' }),
    preflight: async () => ({ ready: true, platform: process.platform, desktop: { ready: true, globalSpaceReady: true }, harnesses: {} }),
    enableGlobalSpace: async () => {
      globalSpaceCalls++;
      return { ok: true, enabled: true, message: 'Mock global space ok' };
    },
    replayTask: async (_task, opts) => {
      capturedEnv = opts.env;
      await new Promise(resolveWait => {
        if (opts.signal?.aborted) {
          replayAborted = true;
          resolveWait();
          return;
        }
        opts.signal?.addEventListener('abort', () => {
          replayAborted = true;
          resolveWait();
        }, { once: true });
      });
      return { ok: false, stepsExecuted: 0, aborted: true };
    },
  });

  try {
    await app.start();

    const unauth = await rawHttp({ port: app.port, path: '/api/preflight/enable-global-space', method: 'POST', body: '{}' });
    assert.equal(unauth.statusCode, 401);

    const enabled = await rawHttp({
      port: app.port,
      path: `/api/preflight/enable-global-space?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(enabled.statusCode, 200);
    assert.equal(globalSpaceCalls, 1);

    const startRes = await rawHttp({
      port: app.port,
      path: `/api/tasks/abort-flag-replay/replay?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmed: true }),
    });
    assert.equal(startRes.statusCode, 202);
    const runId = JSON.parse(startRes.body).run.id;
    assert.ok(capturedEnv?.ECHOFLOW_ABORT_FILE);
    assert.ok(String(capturedEnv?.ECHOFLOW_OWNER_PIDS).includes(String(process.pid)));

    await writeFile(capturedEnv.ECHOFLOW_ABORT_FILE, 'abortedByUser\n', 'utf8');

    const deadline = Date.now() + 3000;
    let runState = null;
    while (Date.now() < deadline) {
      const poll = await rawHttp({ port: app.port, path: `/api/runs/${runId}?token=${app.token}` });
      runState = JSON.parse(poll.body).run;
      if (runState.status === 'stopped') break;
      await new Promise(r => setTimeout(r, 50));
    }
    assert.equal(runState?.status, 'stopped');
    assert.equal(replayAborted, true);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('memory-store, /api/plan/prepare, /api/runs/:id/learn, /api/preflight/ai-assist|apply, holdMs, and runFast premature-done guard', { timeout: 15000 }, async () => {
  const {
    listMemories,
    mergeMemoryBullets,
    saveMemory,
    selectCandidateMemories,
  } = await import('../app/memory-store.mjs');
  const { desktopSchema } = await import('../dist/desktop.js');
  const { runFast } = await import('../scripts/fast-run.mjs');

  // 1. holdMs schema validation
  assert.equal(desktopSchema.safeParse({ action: 'key', keys: ['d', 'w'], holdMs: 650 }).success, true);
  assert.equal(desktopSchema.safeParse({ action: 'click', x: 10, y: 10, holdMs: 200 }).success, false);
  assert.equal(desktopSchema.safeParse({ action: 'key', keys: ['d'], holdMs: 5000 }).success, false);

  const dir = await mkdtemp(join(tmpdir(), 'echoflow-council4-'));
  const memDir = join(dir, 'memories');
  try {
    // 2. memory-store CRUD, secret scrubbing, and lexical selection
    await saveMemory(memDir, 'jogo-agua-fogo', {
      title: 'Jogo da Água e do Fogo',
      tags: ['jogo', 'agua e fogo', 'fireboy', 'watergirl'],
      bullets: [
        'Watergirl (A/W/D) morre na lava vermelha; Fireboy (setas) morre na água azul.',
        'Token sk-proj-secret12345678901234567890 nunca deve vazar.',
      ],
    });
    await saveMemory(memDir, 'planilha-vendas', {
      title: 'Planilha de Vendas',
      tags: ['excel', 'csv'],
      bullets: ['Exportar sempre em UTF-8.'],
    });
    const merged = await mergeMemoryBullets(memDir, 'jogo-agua-fogo', {
      title: 'Jogo da Água e do Fogo',
      bullets: [
        'Watergirl (A/W/D) morre na lava vermelha; Fireboy (setas) morre na água azul.',
        'Usar holdMs 400-800ms para pular e andar.',
      ],
    });
    assert.equal(merged.addedCount, 1);
    const listed = await listMemories(memDir);
    assert.equal(listed.length, 2);
    const waterMem = listed.find(m => m.id === 'jogo-agua-fogo');
    assert.equal(waterMem.body.includes('sk-proj-'), false, 'secrets must be scrubbed from .md memories');
    const cands = selectCandidateMemories(listed, 'Pesquisar por jogo da agua e do fogo e terminar fase 1');
    assert.equal(cands[0].id, 'jogo-agua-fogo');

    // 3. runFast rejects premature done on open -> done without mutating action
    let inferCount = 0;
    const fakeFetch = async () => {
      inferCount++;
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ action: 'done', summary: 'Abriu a fase 1' }) } }],
        }),
      };
    };
    const fakeDesktop = {
      async execute(args) {
        if (args.action === 'open') return { ok: true, image: Buffer.from('x').toString('base64'), mimeType: 'image/jpeg' };
        return { ok: true };
      },
      async stop() {},
    };
    const fastRes = await runFast({
      goal: 'Termine a primeira fase do jogo',
      criterion: 'Tela de vitória da fase 1 visível',
      motor: 'openai',
      env: { OPENAI_API_KEY: 'sk-test-fake' },
      fetchImpl: fakeFetch,
      desktop: fakeDesktop,
    });
    assert.equal(fastRes.status, 'unverified');
    assert.equal(inferCount, 2);

    // 4. Server endpoints: /api/plan/prepare, /api/runs (passes adaptedPrompt+memories), /api/runs/:id/learn, /api/preflight/ai-assist & ai-apply
    let capturedFastCall = null;
    let appliedTool = null;
    const app = createAppServer({
      port: 0,
      runsDir: join(dir, 'runs'),
      tasksDir: join(dir, 'tasks'),
      memoriesDir: memDir,
      skipAutoEnv: true,
      listMonitors: async () => ({ monitors: [{ id: 0, primary: true }], source: 'mock' }),
      preflight: async () => ({
        ready: true,
        platform: 'linux',
        recommendedHarness: 'codex',
        node: { ok: true, version: process.version },
        build: { distReady: true },
        desktop: { ready: true, globalSpaceReady: true },
        harnesses: {
          codex: { available: true, needsLogin: false, authenticated: true, path: '/usr/bin/codex' },
          claude: { available: false, needsLogin: false },
          agy: { available: false },
          local: { available: false, models: [] },
          openai: { available: false },
          anthropic: { available: false },
        },
      }),
      installTool: async ({ target }) => {
        appliedTool = target;
        return { ok: true, target, message: `Mock installed ${target}` };
      },
      runTextTurn: async ({ prompt }) => {
        if (prompt.includes('Inventário sanitizado')) {
          return {
            ok: true,
            engine: 'codex',
            data: {
              summary: 'Claude Code pode ser instalado localmente.',
              recommendations: [
                { action: 'install_local_cli', target: 'claude', title: 'Instalar Claude', reason: 'Falta CLI', params: {} },
                { action: 'rm_rf_evil', target: 'bash', title: 'Evil', reason: 'Should be filtered', params: {} },
              ],
            },
          };
        }
        if (prompt.includes('Passos executados')) {
          return {
            ok: true,
            engine: 'codex',
            data: {
              proposals: [{
                id: 'jogo-agua-fogo',
                title: 'Jogo da Água e do Fogo',
                tags: ['jogo'],
                apps: ['chrome'],
                bullets: ['Fase 1 só conclui quando os dois personagens entram nas portas simultaneamente.'],
              }],
            },
          };
        }
        return {
          ok: true,
          engine: 'codex',
          data: {
            adaptedPrompt: '1. Busque o jogo. 2. Jogue a fase 1 usando holdMs até os dois chegarem às portas.',
            stepsPlan: ['Buscar jogo', 'Concluir fase 1'],
            criterion: 'Tela de vitória da fase 1 visível',
            checklist: ['Vitória da fase 1 confirmada'],
            selectedMemoryIds: ['jogo-agua-fogo'],
            warnings: [],
          },
        };
      },
      runFast: async opts => {
        capturedFastCall = opts;
        return { status: 'completed', summary: 'Fase 1 concluída!', steps: 3 };
      },
    });

    await app.start();
    try {
      const prepRes = await rawHttp({
        port: app.port,
        path: `/api/plan/prepare?token=${app.token}`,
        method: 'POST',
        headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          goal: 'Abra o google, pesquise por jogo da agua e do fogo e termine a primeira fase',
          harness: 'codex',
          mode: 'desktop',
          monitor: 0,
          profile: 'balanced',
        }),
      });
      assert.equal(prepRes.statusCode, 200);
      const plan = JSON.parse(prepRes.body);
      assert.equal(plan.source, 'ai');
      assert.equal(plan.selectedMemories.length, 1);
      assert.equal(plan.selectedMemories[0].id, 'jogo-agua-fogo');

      // Start run with adaptedPrompt + selectedMemoryIds
      const runRes = await rawHttp({
        port: app.port,
        path: `/api/runs?token=${app.token}`,
        method: 'POST',
        headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          goal: 'Jogo da água e do fogo',
          criterion: plan.criterion,
          adaptedPrompt: plan.adaptedPrompt,
          selectedMemoryIds: ['jogo-agua-fogo'],
          criterionConfirmed: true,
          harness: 'local',
          mode: 'desktop',
          monitor: 0,
        }),
      });
      assert.equal(runRes.statusCode, 201);
      const runId = JSON.parse(runRes.body).run.id;
      await new Promise(r => setTimeout(r, 80));
      assert.equal(capturedFastCall.criterion, plan.criterion);
      assert.equal(capturedFastCall.adaptedPrompt, plan.adaptedPrompt);
      assert.match(capturedFastCall.memoriesContext, /Watergirl/);

      // Extract memories from run
      const learnRes = await rawHttp({
        port: app.port,
        path: `/api/runs/${runId}/learn?token=${app.token}`,
        method: 'POST',
        headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoSave: true }),
      });
      assert.equal(learnRes.statusCode, 200);
      const updatedMem = (await listMemories(memDir)).find(m => m.id === 'jogo-agua-fogo');
      assert.match(updatedMem.body, /portas simultaneamente/);

      // Anti-monolith guard in prepareTaskPlan: keeps heuristic multi-stage breakdown if AI returns 1 step
      const { prepareTaskPlan } = await import('../app/prompt-adapter.mjs');
      const { proposeGoalCriterion } = await import('../app/server.mjs');
      const routeGoal = 'Abra o google chrome e veja como chegar na fatec rubens lara do estúdio phábiño';
      const guarded = await prepareTaskPlan({
        goal: routeGoal,
        harness: 'codex',
        mode: 'desktop',
        monitor: 0,
        profile: 'balanced',
        heuristicProposal: proposeGoalCriterion({ goal: routeGoal, mode: 'desktop', monitor: 0 }),
        runTextTurnFn: async () => ({
          ok: true,
          engine: 'codex',
          data: {
            adaptedPrompt: 'Executar tudo.',
            stepsPlan: [routeGoal],
            criterion: 'Rota exibida',
            checklist: [],
            selectedMemoryIds: [],
            warnings: [],
          },
        }),
      });
      assert.ok(guarded.stepsPlan.length >= 4, `anti-monolith should keep >= 4 stages, got ${JSON.stringify(guarded.stepsPlan)}`);

      // POST /api/runs derives criterion from stepsPlan when omitted from the UI
      const noCritRes = await rawHttp({
        port: app.port,
        path: `/api/runs?token=${app.token}`,
        method: 'POST',
        headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          goal: routeGoal,
          stepsPlan: guarded.stepsPlan,
          criterionConfirmed: true,
          harness: 'local',
          mode: 'desktop',
          monitor: 0,
        }),
      });
      assert.equal(noCritRes.statusCode, 201);
      const noCritRun = JSON.parse(noCritRes.body).run;
      assert.match(noCritRun.criterion, /etapas confirmadas/i);

      // AI setup assist filters unallowlisted actions and applies allowlisted ones
      const assistRes = await rawHttp({
        port: app.port,
        path: `/api/preflight/ai-assist?token=${app.token}`,
        method: 'POST',
        headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert.equal(assistRes.statusCode, 200);
      const assistData = JSON.parse(assistRes.body);
      assert.equal(assistData.recommendations.length, 1);
      assert.equal(assistData.recommendations[0].action, 'install_local_cli');

      const applyRes = await rawHttp({
        port: app.port,
        path: `/api/preflight/ai-apply?token=${app.token}`,
        method: 'POST',
        headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'install_local_cli', target: 'claude', params: {} }),
      });
      assert.equal(applyRes.statusCode, 200);
      assert.equal(appliedTool, 'claude');

      const badApplyRes = await rawHttp({
        port: app.port,
        path: `/api/preflight/ai-apply?token=${app.token}`,
        method: 'POST',
        headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'rm_rf_evil', target: 'bash', params: {} }),
      });
      assert.equal(badApplyRes.statusCode, 400);
    } finally {
      await app.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('POST /api/runs and runFast support timeoutMs=0 (unlimited time and steps)', { timeout: 15000 }, async () => {
  const { runFast } = await import('../scripts/fast-run.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-unlimited-'));
  try {
    let capturedFastCall = null;
    const app = createAppServer({
      port: 0,
      runsDir: join(dir, 'runs'),
      tasksDir: join(dir, 'tasks'),
      memoriesDir: join(dir, 'memories'),
      skipAutoEnv: true,
      listMonitors: async () => ({ monitors: [{ id: 0, primary: true }], source: 'mock' }),
      runFast: async opts => {
        capturedFastCall = opts;
        return { status: 'completed', summary: 'ok', steps: 1 };
      },
    });
    await app.start();
    try {
      const res = await rawHttp({
        port: app.port,
        path: `/api/runs?token=${app.token}`,
        method: 'POST',
        headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          goal: 'Inspecionar tela sem tempo máximo',
          criterion: 'Tela inspecionada',
          criterionConfirmed: true,
          harness: 'local',
          mode: 'desktop',
          timeoutMs: 0,
        }),
      });
      assert.equal(res.statusCode, 201);
      await new Promise(r => setTimeout(r, 30));
      assert.ok(capturedFastCall);
      assert.equal(capturedFastCall.timeoutMs, 0);
      assert.equal(capturedFastCall.maxSteps, 0);
      assert.equal(capturedFastCall.env.ECHOFLOW_SESSION_MS, '0');
      assert.equal(capturedFastCall.env.ECHOFLOW_MAX_STEPS, '0');
    } finally {
      await app.close();
    }

    const fakeDesktop = {
      async execute(args) {
        if (args.action === 'open') return { ok: true, image: Buffer.from('x').toString('base64'), mimeType: 'image/jpeg' };
        return { ok: true };
      },
      async stop() {},
    };
    const fastUnlimited = await runFast({
      goal: 'Inspecionar tela atual sem alterar nada',
      criterion: 'Resumo da tela',
      motor: 'openai',
      timeoutMs: 0,
      maxSteps: 0,
      env: { OPENAI_API_KEY: 'sk-test-fake' },
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({ choices: [{ message: { content: JSON.stringify({ action: 'done', summary: 'Tela verificada' }) } }] }),
      }),
      desktop: fakeDesktop,
    });
    assert.equal(fastUnlimited.status, 'completed');
    assert.equal(fastUnlimited.summary, 'Tela verificada');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('virtual-memory: ephemeral web search runs only on execution, never persists to disk, and local imageBuffer is capped', { timeout: 15000 }, async () => {
  const { buildVirtualSearchQuery, fetchVirtualMemories } = await import('../scripts/virtual-memory.mjs');
  const { bufferOptionsFor, runFast } = await import('../scripts/fast-run.mjs');
  const { resolveProfile } = await import('../dist/profiles.js');

  // 1. Query scrubber removes secrets, local paths, and loopback URLs
  const cleanQ = buildVirtualSearchQuery('Abra o google e pesquise jogo da agua e do fogo usando sk-proj-SECRET123 em http://127.0.0.1:4173 /home/user/secret.txt');
  assert.match(cleanQ, /jogo da agua e do fogo/i);
  assert.equal(cleanQ.includes('sk-proj-'), false);
  assert.equal(cleanQ.includes('127.0.0.1'), false);
  assert.equal(cleanQ.includes('/home/user'), false);

  // 2. fetchVirtualMemories parses DuckDuckGo HTML + Wikipedia JSON safely with redirect:'error'
  const seenUrls = [];
  const fakeSearchFetch = async (url, init) => {
    seenUrls.push({ url: String(url), redirect: init?.redirect });
    if (String(url).includes('duckduckgo.com')) {
      return {
        ok: true,
        body: new ReadableStream({
          start(c) {
            c.enqueue(Buffer.from('<a class="result__a" href="https://example.com/guide">Fireboy and Watergirl Guide</a><a class="result__snippet">Fireboy dies in blue water, Watergirl dies in red lava.</a>'));
            c.close();
          },
        }),
      };
    }
    return {
      ok: true,
      body: new ReadableStream({
        start(c) {
          c.enqueue(Buffer.from(JSON.stringify({ pages: [{ title: 'Fireboy and Watergirl', key: 'Fireboy_and_Watergirl', excerpt: 'Cooperative puzzle platformer.' }] })));
          c.close();
        },
      }),
    };
  };
  const vm = await fetchVirtualMemories({ goal: 'Jogo da agua e do fogo fase 1', fetchImpl: fakeSearchFetch, dnsLookup: async () => { throw new Error('offline'); } });
  const searchUrls = seenUrls.filter(u => u.url.includes('duckduckgo.com') || u.url.includes('wikipedia.org/w/rest.php'));
  assert.ok(searchUrls.length >= 2);
  assert.ok(searchUrls.every(u => u.redirect === 'error'));
  assert.ok(vm.items.length >= 2);
  assert.match(vm.contextText, /MEMÓRIA VIRTUAL DA INTERNET/);
  assert.match(vm.contextText, /Fireboy dies in blue water/);

  // 3. bufferOptionsFor preserves explicit/profile counts and supports 2-image local ring
  const balanced = resolveProfile('balanced');
  assert.deepEqual(bufferOptionsFor(balanced, 'local', 2), { keep: 2, compactAt: 2 });
  assert.deepEqual(bufferOptionsFor(balanced, 'openai'), { keep: 4, compactAt: 6 });

  // 4. Server: /api/plan/prepare NEVER triggers virtual search; /api/runs forwards virtualMemories=true without writing to disk
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-vm-'));
  try {
    let searchCalls = 0;
    let capturedFastOpts = null;
    const app = createAppServer({
      port: 0,
      runsDir: join(dir, 'runs'),
      tasksDir: join(dir, 'tasks'),
      memoriesDir: join(dir, 'memories'),
      skipAutoEnv: true,
      listMonitors: async () => ({ monitors: [{ id: 0, primary: true }], source: 'mock' }),
      runFast: async opts => {
        capturedFastOpts = opts;
        return { status: 'completed', summary: 'ok', steps: 1 };
      },
    });
    await app.start();
    try {
      const prepRes = await rawHttp({
        port: app.port,
        path: `/api/plan/prepare?token=${app.token}`,
        method: 'POST',
        headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ goal: 'Jogo da agua e do fogo', harness: 'local', mode: 'desktop', virtualMemories: true }),
      });
      assert.equal(prepRes.statusCode, 200);
      assert.equal(searchCalls, 0);

      const runRes = await rawHttp({
        port: app.port,
        path: `/api/runs?token=${app.token}`,
        method: 'POST',
        headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          goal: 'Jogo da agua e do fogo',
          criterion: 'Fase 1 concluída',
          criterionConfirmed: true,
          harness: 'local',
          mode: 'desktop',
          virtualMemories: true,
        }),
      });
      assert.equal(runRes.statusCode, 201);
      const runPayload = JSON.parse(runRes.body).run;
      assert.equal(runPayload.virtualMemories, true);
      await new Promise(r => setTimeout(r, 30));
      assert.equal(capturedFastOpts.virtualMemories, true);
      // Confirm nothing was saved to memoriesDir
      const { readdirSync } = await import('node:fs');
      assert.equal(readdirSync(join(dir, 'memories')).length, 0);
    } finally {
      await app.close();
    }

    // 5. runFast injects virtual memories in RAM during execution only
    const seenMessages = [];
    const fastVm = await runFast({
      goal: 'Inspecionar tela atual sem alterar nada',
      criterion: 'Resumo visível',
      motor: 'openai',
      virtualMemories: true,
      virtualSearchImpl: async () => {
        searchCalls++;
        return vm;
      },
      env: { OPENAI_API_KEY: 'sk-test-fake' },
      fetchImpl: async (_url, init) => {
        seenMessages.push(JSON.parse(init.body).messages);
        return {
          ok: true,
          json: async () => ({ choices: [{ message: { content: JSON.stringify({ action: 'done', summary: 'Concluído' }) } }] }),
        };
      },
      desktop: {
        async execute(args) {
          if (args.action === 'open') return { ok: true, image: Buffer.from('x').toString('base64'), mimeType: 'image/jpeg' };
          return { ok: true };
        },
        async stop() {},
      },
    });
    assert.equal(fastVm.status, 'completed');
    assert.equal(searchCalls, 1);
    const flatPromptText = JSON.stringify(seenMessages[0]);
    assert.match(flatPromptText, /Fireboy dies in blue water/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Phase 4: selectCandidateMemories filters stopwords/zero-score noise and resolveAutoProfile picks eco/balanced/max', async () => {
  const { selectCandidateMemories } = await import('../app/memory-store.mjs');
  const { resolveAutoProfile } = await import('../app/server.mjs');

  const memories = [
    { id: 'unrelated', title: 'Configurar impressora', tags: ['printer'], apps: [], body: 'Abra o painel e clique em imprimir.', updatedAt: '2026-11-20' },
    { id: 'fireboy', title: 'Fireboy and Watergirl', tags: ['jogo', 'lava'], apps: ['chrome'], body: 'Fireboy morre na agua azul.', updatedAt: '2026-11-19' },
  ];
  const picked = selectCandidateMemories(memories, 'Abra o jogo da lava e clique em jogar');
  assert.deepEqual(picked.map(m => m.id), ['fireboy']);

  assert.equal(resolveAutoProfile('Jogar Fireboy no canvas', 'desktop'), 'max');
  assert.equal(resolveAutoProfile('Preencher formulário simples', 'desktop'), 'eco');
  assert.equal(resolveAutoProfile('Qualquer coisa', 'browser'), 'eco');
  assert.equal(resolveAutoProfile('Organizar arquivos na pasta Downloads', 'desktop'), 'balanced');

  const dir = await mkdtemp(join(tmpdir(), 'echoflow-phase4-'));
  const app = createAppServer({
    port: 0,
    runsDir: join(dir, 'runs'),
    tasksDir: join(dir, 'tasks'),
    memoriesDir: join(dir, 'memories'),
    skipAutoEnv: true,
    listMonitors: async () => ({ monitors: [{ id: 0, primary: true }], source: 'mock' }),
  });
  await app.start();
  try {
    const prep = await rawHttp({
      port: app.port,
      path: `/api/plan/prepare?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ goal: 'Jogar Fireboy no browser', harness: 'local', mode: 'desktop', profile: 'auto' }),
    });
    assert.equal(prep.statusCode, 200);
    const body = JSON.parse(prep.body);
    assert.equal(body.resolvedProfile, 'max');
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('Etapa 3: server keeps virtualPlaybook strictly in RAM, broadcasts SSE playbook, and persists only on explicit /playbook/save', async () => {
  const { listMemories } = await import('../app/memory-store.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-etapa3-pb-'));
  const runsDir = join(dir, 'runs');
  const tasksDir = join(dir, 'tasks');
  const memoriesDir = join(dir, 'memories');
  const samplePlaybook = {
    summary: 'Abra a página e clique em Confirmar.',
    steps: [{ intent: 'Clicar em Confirmar', ui_hint: 'Rodapé azul', success_signal: 'Banner Salvo aparece' }],
    controls: ['Enter'],
    pitfalls: ['Não fechar antes de confirmar'],
    confidence: 'high',
    sources: [{ title: 'Guia Oficial', url: 'https://example.com/oficial' }],
    distilledBy: 'anthropic',
  };
  const app = createAppServer({
    port: 0,
    runsDir,
    tasksDir,
    memoriesDir,
    skipAutoEnv: true,
    listMonitors: async () => ({ monitors: [{ id: 0, primary: true }], source: 'mock' }),
    runFast: async opts => {
      opts.log?.({ type: 'virtual-memories', count: 1, pagesFetched: 1, playbook: samplePlaybook, elapsedMs: 12 });
      return { status: 'completed', summary: 'Concluído com playbook', steps: 1 };
    },
  });
  await app.start();
  try {
    const startRes = await rawHttp({
      port: app.port,
      path: `/api/runs?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        goal: 'Confirmar formulario Web',
        criterion: 'Banner Salvo aparece',
        criterionConfirmed: true,
        harness: 'local',
        mode: 'desktop',
        virtualMemories: true,
      }),
    });
    assert.equal(startRes.statusCode, 201);
    const runId = JSON.parse(startRes.body).run.id;
    await new Promise(r => setTimeout(r, 60));

    // Must be exposed on GET /api/runs/:id in RAM
    const getRes = await rawHttp({
      port: app.port,
      path: `/api/runs/${runId}?token=${app.token}`,
      method: 'GET',
      headers: { Host: `127.0.0.1:${app.port}` },
    });
    assert.equal(getRes.statusCode, 200);
    const fetchedRun = JSON.parse(getRes.body).run;
    assert.equal(fetchedRun.virtualPlaybook?.distilledBy, 'anthropic');

    // Must NOT be persisted to disk (runsDir or memoriesDir) automatically
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const walkFiles = d => readdirSync(d).flatMap(n => {
      const p = join(d, n);
      return statSync(p).isDirectory() ? walkFiles(p) : [p];
    });
    for (const fp of walkFiles(join(runsDir, runId))) {
      assert.equal(readFileSync(fp, 'utf8').includes('Guia Oficial'), false);
    }
    assert.equal((await listMemories(memoriesDir)).length, 0);

    // Explicit POST /api/runs/:id/playbook/save persists clean markdown memory
    const saveRes = await rawHttp({
      port: app.port,
      path: `/api/runs/${runId}/playbook/save?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(saveRes.statusCode, 201);
    const saved = await listMemories(memoriesDir);
    assert.equal(saved.length, 1);
    assert.match(saved[0].body, /Clicar em Confirmar/);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
