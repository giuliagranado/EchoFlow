import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const APP_CONFIG_FILENAME = 'app-config.json';
export const DEFAULT_TOOLS_SUBDIR = 'artifacts/tools';
export const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';
export const LINUX_WAYLAND_INSTALL_CMD = 'sudo apt install -y python3-gi gir1.2-gstreamer-1.0 gstreamer1.0-pipewire gstreamer1.0-plugins-base gstreamer1.0-plugins-good';

const DEFAULT_REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const CONFIG_ENV_MAP = {
  claudeBin: 'ECHOFLOW_CLAUDE_BIN',
  agyBin: 'ECHOFLOW_AGY_BIN',
  ollamaUrl: 'ECHOFLOW_OLLAMA_URL',
  localVlmModel: 'ECHOFLOW_LOCAL_VLM_MODEL',
};

function parseSemverTuple(name) {
  const m = String(name ?? '').match(/^v?(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
}

function listDescVersionBins(rootDir, suffixSegments) {
  if (!existsSync(rootDir)) return [];
  try {
    return readdirSync(rootDir)
      .sort((a, b) => {
        const av = parseSemverTuple(a);
        const bv = parseSemverTuple(b);
        for (let i = 0; i < 3; i++) {
          if (bv[i] !== av[i]) return bv[i] - av[i];
        }
        return b.localeCompare(a);
      })
      .map(ver => join(rootDir, ver, ...suffixSegments));
  } catch {
    return [];
  }
}

export function defaultConfigPath(repoRoot = DEFAULT_REPO_ROOT) {
  return resolve(repoRoot, 'artifacts', APP_CONFIG_FILENAME);
}

/** Returns standard PATH candidate directories on Windows and Linux (and macOS fallback). */
export function getStandardPathDirs({
  env = process.env,
  homeDir = homedir(),
  platform = process.platform,
  repoRoot = DEFAULT_REPO_ROOT,
  execPath = process.execPath,
} = {}) {
  const dirs = [];
  if (execPath) dirs.push(dirname(execPath));
  if (repoRoot) dirs.push(resolve(repoRoot, DEFAULT_TOOLS_SUBDIR, 'node_modules', '.bin'));

  if (platform === 'win32') {
    const appData = env.APPDATA ?? join(homeDir, 'AppData', 'Roaming');
    const localAppData = env.LOCALAPPDATA ?? join(homeDir, 'AppData', 'Local');
    dirs.push(
      join(appData, 'npm'),
      join(localAppData, 'Programs', 'nodejs'),
      join(homeDir, '.local', 'bin'),
      join(homeDir, '.gemini', 'bin'),
      join(homeDir, '.gemini', 'antigravity', 'bin'),
      join(appData, 'Antigravity', 'bin'),
      join(localAppData, 'Programs', 'antigravity'),
      join(homeDir, '.claude', 'local'),
      join(homeDir, '.claude', 'bin'),
      join(localAppData, 'Programs', 'claude-code'),
      join(homeDir, 'scoop', 'shims'),
      join(localAppData, 'Microsoft', 'WinGet', 'Links'),
      join(homeDir, '.volta', 'bin'),
      join(homeDir, '.cargo', 'bin'),
      'C:\\Program Files\\nodejs',
      'C:\\Program Files\\Git\\cmd',
    );
  } else {
    dirs.push(
      join(homeDir, '.local', 'bin'),
      join(homeDir, '.gemini', 'bin'),
      join(homeDir, '.gemini', 'antigravity', 'bin'),
      join(homeDir, '.claude', 'local'),
      join(homeDir, '.claude', 'bin'),
      join(homeDir, '.npm-global', 'bin'),
      join(homeDir, '.volta', 'bin'),
      join(homeDir, '.cargo', 'bin'),
      join(homeDir, '.asdf', 'shims'),
      join(homeDir, '.local', 'share', 'mise', 'shims'),
      ...listDescVersionBins(join(homeDir, '.nvm', 'versions', 'node'), ['bin']),
      ...listDescVersionBins(join(homeDir, '.local', 'share', 'fnm', 'node-versions'), ['installation', 'bin']),
      '/usr/local/bin',
      '/snap/bin',
    );
  }

  const seen = new Set();
  const out = [];
  for (const d of dirs) {
    if (!d) continue;
    const key = platform === 'win32' ? d.toLowerCase() : d;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(d);
  }
  return out;
}

/** Appends existing standard tool directories to env PATH/Path without duplicating entries. */
export function augmentProcessPath({
  env = process.env,
  homeDir = homedir(),
  platform = process.platform,
  repoRoot = DEFAULT_REPO_ROOT,
  extraDirs = [],
  existsSyncFn = existsSync,
  execPath = process.execPath,
} = {}) {
  const sep = platform === 'win32' ? ';' : ':';
  const pathKey = platform === 'win32'
    ? (Object.keys(env).find(k => k.toUpperCase() === 'PATH') ?? 'PATH')
    : 'PATH';

  const currentRaw = String(env[pathKey] ?? '');
  const currentDirs = currentRaw.split(sep).map(s => s.trim()).filter(Boolean);
  const seen = new Set(currentDirs.map(d => (platform === 'win32' ? d.toLowerCase() : d)));

  const candidates = [
    ...extraDirs.filter(Boolean),
    ...getStandardPathDirs({ env, homeDir, platform, repoRoot, execPath }),
  ];

  const added = [];
  for (const dir of candidates) {
    const key = platform === 'win32' ? dir.toLowerCase() : dir;
    if (seen.has(key)) continue;
    if (!existsSyncFn(dir)) continue;
    seen.add(key);
    currentDirs.push(dir);
    added.push(dir);
  }

  const pathValue = currentDirs.join(sep);
  env[pathKey] = pathValue;
  return { pathKey, added, pathValue };
}

function sanitizeAppConfig(raw) {
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  for (const field of ['claudeBin', 'agyBin', 'ollamaUrl', 'localVlmModel']) {
    if (typeof raw[field] === 'string' && raw[field].trim()) {
      out[field] = raw[field].trim();
    }
  }
  if (Array.isArray(raw.extraPathDirs)) {
    const dirs = raw.extraPathDirs.filter(d => typeof d === 'string' && d.trim()).map(d => d.trim());
    if (dirs.length > 0) out.extraPathDirs = dirs;
  }
  return out;
}

export function loadAppConfig(configPath = defaultConfigPath()) {
  try {
    const raw = readFileSync(configPath, 'utf8');
    return sanitizeAppConfig(JSON.parse(raw));
  } catch {
    return {};
  }
}

export async function saveAppConfig(configPath = defaultConfigPath(), patch = {}) {
  const existing = loadAppConfig(configPath);
  const merged = { ...existing };

  for (const field of ['claudeBin', 'agyBin', 'ollamaUrl', 'localVlmModel']) {
    if (!(field in patch)) continue;
    const val = typeof patch[field] === 'string' ? patch[field].trim() : '';
    if (val) merged[field] = val;
    else delete merged[field];
  }
  if ('extraPathDirs' in patch) {
    if (Array.isArray(patch.extraPathDirs)) {
      const cleaned = patch.extraPathDirs.filter(d => typeof d === 'string' && d.trim()).map(d => d.trim());
      if (cleaned.length > 0) merged.extraPathDirs = cleaned;
      else delete merged.extraPathDirs;
    } else {
      delete merged.extraPathDirs;
    }
  }

  await mkdir(dirname(configPath), { recursive: true });
  await writeFile(configPath, JSON.stringify(merged, null, 2) + '\n', 'utf8');
  return merged;
}

export function applyAppConfigToEnv(config = {}, env = process.env, { clearUnset = false } = {}) {
  for (const [field, envKey] of Object.entries(CONFIG_ENV_MAP)) {
    const val = typeof config[field] === 'string' ? config[field].trim() : '';
    if (val) env[envKey] = val;
    else if (clearUnset) delete env[envKey];
  }
  return env;
}

function collectNewestTsMtimeMs(dir) {
  let newest = 0;
  if (!existsSync(dir)) return newest;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = collectNewestTsMtimeMs(full);
      if (sub > newest) newest = sub;
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      const mtime = statSync(full).mtimeMs;
      if (mtime > newest) newest = mtime;
    }
  }
  return newest;
}

/** Returns true if dist/index.js or dist/profiles.js is missing or older than any src/*.ts file. */
export function isBuildStale(repoRoot = DEFAULT_REPO_ROOT) {
  const distIndex = resolve(repoRoot, 'dist', 'index.js');
  const distProfiles = resolve(repoRoot, 'dist', 'profiles.js');
  if (!existsSync(distIndex) || !existsSync(distProfiles)) return true;
  try {
    const distMtime = statSync(distIndex).mtimeMs;
    const newestSrc = collectNewestTsMtimeMs(resolve(repoRoot, 'src'));
    return newestSrc > distMtime;
  } catch {
    return true;
  }
}

/** Ensures Node >= 20, node_modules installed, and dist/ compiled before launching server. */
export function ensureBootstrap({ repoRoot = DEFAULT_REPO_ROOT, onStatus = () => {}, env = process.env } = {}) {
  const match = String(process.version ?? '').match(/^v(\d+)\./);
  const major = match ? Number.parseInt(match[1], 10) : 0;
  if (!Number.isInteger(major) || major < 20) {
    throw new Error(`Node.js >= 20 é obrigatório (encontrado: ${process.version}).`);
  }

  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const useShell = process.platform === 'win32';
  let installedDeps = false;
  let builtDist = false;

  const sdkMarker = resolve(repoRoot, 'node_modules', '@modelcontextprotocol', 'sdk', 'package.json');
  if (!existsSync(sdkMarker)) {
    onStatus('Primeira execução: instalando dependências (npm ci)…');
    let res = spawnSync(npmCmd, ['ci'], { cwd: repoRoot, env, stdio: 'inherit', shell: useShell });
    if (res.status !== 0) {
      onStatus('Tentando fallback com npm install…');
      res = spawnSync(npmCmd, ['install'], { cwd: repoRoot, env, stdio: 'inherit', shell: useShell });
    }
    if (res.status !== 0) {
      throw new Error(`Falha ao instalar dependências (código ${res.status ?? 'desconhecido'}).`);
    }
    installedDeps = true;
  }

  if (isBuildStale(repoRoot)) {
    onStatus('Compilando servidor MCP (npm run build)…');
    const res = spawnSync(npmCmd, ['run', 'build'], { cwd: repoRoot, env, stdio: 'inherit', shell: useShell });
    if (res.status !== 0) {
      throw new Error(`Falha ao compilar o EchoFlow (npm run build, código ${res.status ?? 'desconhecido'}).`);
    }
    builtDist = true;
  }

  return { nodeVersion: process.version, installedDeps, builtDist };
}

async function resolvePlaywrightChromiumPath({ existsSyncFn = existsSync } = {}) {
  try {
    const pw = await import('playwright');
    const execPath = pw?.chromium?.executablePath?.();
    if (typeof execPath === 'string' && execPath && existsSyncFn(execPath)) {
      return execPath;
    }
  } catch {
    // Playwright not installed or browser binary missing.
  }
  return null;
}

/** Finds an installed Chromium-family browser (Edge, Chrome, Brave, or Playwright Chromium) for standalone `--app=` mode. */
export async function findAppBrowser({
  platform = process.platform,
  env = process.env,
  existsSyncFn = existsSync,
  whichFn,
  playwrightExecutablePath,
} = {}) {
  if (platform === 'win32') {
    const pf = env.ProgramFiles || env.PROGRAMFILES || 'C:\\Program Files';
    const pf86 = env['ProgramFiles(x86)'] || env.PROGRAMFILESX86 || 'C:\\Program Files (x86)';
    const local = env.LOCALAPPDATA || '';
    const candidates = [
      { name: 'Microsoft Edge', command: join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe') },
      { name: 'Microsoft Edge', command: join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe') },
      ...(local ? [{ name: 'Microsoft Edge', command: join(local, 'Microsoft', 'Edge', 'Application', 'msedge.exe') }] : []),
      { name: 'Google Chrome', command: join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe') },
      { name: 'Google Chrome', command: join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe') },
      ...(local ? [{ name: 'Google Chrome', command: join(local, 'Google', 'Chrome', 'Application', 'chrome.exe') }] : []),
      { name: 'Brave', command: join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe') },
      ...(local ? [{ name: 'Brave', command: join(local, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe') }] : []),
    ];
    for (const c of candidates) {
      if (existsSyncFn(c.command)) return { ...c, kind: 'chromium' };
    }
  } else {
    const names = [
      { bin: 'google-chrome', name: 'Google Chrome' },
      { bin: 'google-chrome-stable', name: 'Google Chrome' },
      { bin: 'chromium', name: 'Chromium' },
      { bin: 'chromium-browser', name: 'Chromium' },
      { bin: 'microsoft-edge', name: 'Microsoft Edge' },
      { bin: 'microsoft-edge-stable', name: 'Microsoft Edge' },
      { bin: 'brave-browser', name: 'Brave' },
    ];
    const pathDirs = String(env.PATH ?? '').split(delimiter).map(s => s.trim()).filter(Boolean);
    for (const { bin, name } of names) {
      if (typeof whichFn === 'function') {
        const hit = whichFn(bin);
        if (hit && existsSyncFn(hit)) return { name, command: hit, kind: 'chromium' };
      } else {
        for (const dir of pathDirs) {
          const full = join(dir, bin);
          if (existsSyncFn(full)) return { name, command: full, kind: 'chromium' };
        }
      }
    }
    const fixed = [
      { name: 'Chromium', command: '/snap/bin/chromium' },
      { name: 'Google Chrome', command: '/usr/bin/google-chrome' },
      { name: 'Chromium', command: '/usr/bin/chromium' },
      { name: 'Chromium', command: '/usr/bin/chromium-browser' },
    ];
    for (const c of fixed) {
      if (existsSyncFn(c.command)) return { ...c, kind: 'chromium' };
    }
  }

  const pwPath = playwrightExecutablePath !== undefined
    ? (playwrightExecutablePath && existsSyncFn(playwrightExecutablePath) ? playwrightExecutablePath : null)
    : await resolvePlaywrightChromiumPath({ existsSyncFn });
  if (pwPath) {
    return { name: 'Chromium (Playwright)', command: pwPath, kind: 'chromium' };
  }
  return null;
}

function probeBinaryVersion(binPath, resolveBinInvocationFn, env) {
  try {
    const inv = resolveBinInvocationFn(binPath, ['--version']);
    return execFileSync(inv.command, inv.args, {
      env,
      encoding: 'utf8',
      shell: inv.shell,
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    }).trim() || null;
  } catch {
    return null;
  }
}

async function probeHarnessCli({ name, resolver, resolveBinInvocationFn, env, homeDir, platform, toolsDir, missingHint }) {
  try {
    const resolved = resolver({ env, homeDir, platform, toolsDir });
    const cmd = resolved.command;
    const looksLikePath = cmd.includes('/') || cmd.includes('\\');
    if (looksLikePath && !existsSync(cmd)) {
      return { available: false, path: null, version: null, error: `Caminho configurado não encontrado: ${cmd}`, hint: missingHint };
    }
    const version = resolveBinInvocationFn ? probeBinaryVersion(cmd, resolveBinInvocationFn, env) : null;
    return { available: true, path: cmd, version, error: null, hint: null };
  } catch (error) {
    return { available: false, path: null, version: null, error: String(error?.message ?? error), hint: missingHint };
  }
}

async function probeOllama({ ollamaUrl, preferredModel, fetchImpl = fetch }) {
  const cleanUrl = (ollamaUrl || DEFAULT_OLLAMA_URL).replace(/\/+$/, '');
  try {
    const res = await fetchImpl(`${cleanUrl}/api/tags`, { signal: AbortSignal.timeout(800) });
    if (!res.ok) {
      return { available: false, url: cleanUrl, model: preferredModel || 'lfm3-vl', models: [], error: `HTTP ${res.status}` };
    }
    const data = await res.json().catch(() => ({}));
    const models = Array.isArray(data?.models) ? data.models.map(m => m?.name).filter(Boolean) : [];
    const chosen = preferredModel
      || models.find(m => /lfm3-vl/i.test(m))
      || models[0]
      || 'lfm3-vl';
    return { available: true, url: cleanUrl, model: chosen, models, error: null };
  } catch {
    return { available: false, url: cleanUrl, model: preferredModel || 'lfm3-vl', models: [], error: 'Ollama não respondeu em ' + cleanUrl };
  }
}

function probeDesktopSupport({ repoRoot, env, platform }) {
  if (platform === 'win32') {
    const rustWorker = existsSync(resolve(repoRoot, 'dist', 'echoflow-win-worker.exe'));
    return {
      ready: true,
      backend: rustWorker ? 'rust-dxgi-uia' : 'win32-powershell',
      rustWorker,
      sessionType: 'win32',
      note: rustWorker
        ? 'Worker nativo Rust (DXGI + UIA3) ativo.'
        : 'Usando worker PowerShell Win32 + UIA (funciona imediatamente).',
    };
  }
  const sessionType = env.XDG_SESSION_TYPE || (env.WAYLAND_DISPLAY ? 'wayland' : (env.DISPLAY ? 'x11' : 'unknown'));
  const pythonBin = env.ECHOFLOW_PYTHON || 'python3';
  let hasPythonGiPipewire = false;
  try {
    execFileSync(pythonBin, [
      '-c',
      "import gi; gi.require_version('Gst','1.0'); from gi.repository import Gst; Gst.init(None); assert Gst.ElementFactory.find('pipewiresrc')",
    ], { env, timeout: 3000, stdio: 'ignore' });
    hasPythonGiPipewire = true;
  } catch {
    hasPythonGiPipewire = false;
  }
  const ready = Boolean((env.WAYLAND_DISPLAY || env.DISPLAY) && hasPythonGiPipewire);
  return {
    ready,
    backend: 'xdg-desktop-portal',
    sessionType,
    hasPythonGiPipewire,
    installCmd: LINUX_WAYLAND_INSTALL_CMD,
    note: ready
      ? `Sessão gráfica ${sessionType} com PyGObject + PipeWire prontos.`
      : 'No Ubuntu/Wayland, verifique sessão gráfica ativa e dependências python3-gi / gstreamer1.0-pipewire.',
  };
}

/** Runs non-destructive preflight checks for harnesses, browser, build, and desktop backend. */
export async function runPreflight({
  repoRoot = DEFAULT_REPO_ROOT,
  env = process.env,
  homeDir = homedir(),
  platform = process.platform,
  configPath = defaultConfigPath(repoRoot),
  fetchImpl = fetch,
} = {}) {
  const config = loadAppConfig(configPath);
  const probeEnv = { ...env };
  applyAppConfigToEnv(config, probeEnv);
  augmentProcessPath({ env: probeEnv, homeDir, platform, repoRoot, extraDirs: config.extraPathDirs ?? [] });

  const nodeMatch = String(process.version ?? '').match(/^v(\d+)\./);
  const nodeMajor = nodeMatch ? Number.parseInt(nodeMatch[1], 10) : 0;
  const distIndex = resolve(repoRoot, 'dist', 'index.js');
  const distReady = existsSync(distIndex) && existsSync(resolve(repoRoot, 'dist', 'profiles.js'));
  const rustWorker = platform === 'win32' && existsSync(resolve(repoRoot, 'dist', 'echoflow-win-worker.exe'));

  let resolveClaudeFn = null;
  let resolveAgyFn = null;
  let resolveBinInvocationFn = null;
  try {
    const mod = await import('../scripts/claude-desktop-autonomous.mjs');
    resolveClaudeFn = mod.resolveClaudeBinary;
    resolveAgyFn = mod.resolveAgyBinary;
  } catch {}
  try {
    const runMod = await import('../scripts/harness-run.mjs');
    resolveBinInvocationFn = runMod.resolveBinInvocation;
  } catch {}

  const toolsDir = resolve(repoRoot, DEFAULT_TOOLS_SUBDIR);
  const [browser, playwrightExec, claude, agy, local] = await Promise.all([
    findAppBrowser({ platform, env: probeEnv }),
    resolvePlaywrightChromiumPath(),
    resolveClaudeFn
      ? probeHarnessCli({
          name: 'claude',
          resolver: resolveClaudeFn,
          resolveBinInvocationFn,
          env: probeEnv,
          homeDir,
          platform,
          toolsDir,
          missingHint: 'Clique em "Instalar Claude Code localmente" ou informe o caminho do executável.',
        })
      : Promise.resolve({ available: false, path: null, version: null, error: 'Dependências não instaladas', hint: 'Execute npm ci' }),
    resolveAgyFn
      ? probeHarnessCli({
          name: 'agy',
          resolver: resolveAgyFn,
          resolveBinInvocationFn,
          env: probeEnv,
          homeDir,
          platform,
          toolsDir,
          missingHint: 'Instale o Antigravity CLI (agy) ou informe o caminho abaixo.',
        })
      : Promise.resolve({ available: false, path: null, version: null, error: 'Dependências não instaladas', hint: 'Execute npm ci' }),
    probeOllama({
      ollamaUrl: config.ollamaUrl || probeEnv.ECHOFLOW_OLLAMA_URL || DEFAULT_OLLAMA_URL,
      preferredModel: config.localVlmModel || probeEnv.ECHOFLOW_LOCAL_VLM_MODEL,
      fetchImpl,
    }),
  ]);

  const desktop = probeDesktopSupport({ repoRoot, env: probeEnv, platform });
  const recommendedHarness = claude.available ? 'claude' : (agy.available ? 'agy' : (local.available ? 'local' : null));
  const target = `"${process.execPath}" "${distIndex}"`;

  return {
    platform,
    repoRoot,
    configPath,
    config,
    node: { version: process.version, path: process.execPath, ok: nodeMajor >= 20 },
    build: { distReady, rustWorker },
    browser,
    playwright: { chromiumInstalled: Boolean(playwrightExec), executablePath: playwrightExec },
    desktop,
    harnesses: { claude, agy, local },
    recommendedHarness,
    ready: Boolean(recommendedHarness) && distReady && nodeMajor >= 20,
    mcpCommands: {
      claude: `claude mcp add --scope local --transport stdio echoflow -e ECHOFLOW_DESKTOP=1 -- ${target}`,
      agy: `agy mcp add -e ECHOFLOW_DESKTOP=1 echoflow ${target}`,
    },
  };
}

function runSpawnCaptured(command, args, { cwd, env, shell, timeoutMs }) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, {
      cwd,
      env,
      shell,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let output = '';
    const append = chunk => {
      output = (output + String(chunk)).slice(-32000);
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      rejectPromise(new Error(`Instalação excedeu ${Math.round(timeoutMs / 1000)}s.\n${output}`));
    }, timeoutMs);
    timer.unref?.();
    child.on('error', err => {
      clearTimeout(timer);
      rejectPromise(err);
    });
    child.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolvePromise({ ok: true, output });
      else rejectPromise(new Error(`Comando encerrou com código ${code}.\n${output}`));
    });
  });
}

/** Installs an allowlisted local tool ('claude' into artifacts/tools or 'chromium' via Playwright). */
export async function installLocalTool({ target, repoRoot = DEFAULT_REPO_ROOT, env = process.env } = {}) {
  if (target !== 'claude' && target !== 'chromium') {
    throw Object.assign(new Error(`Alvo de instalação inválido: ${target}. Use "claude" ou "chromium".`), { statusCode: 400 });
  }
  const useShell = process.platform === 'win32';
  const augmentedEnv = { ...env };
  augmentProcessPath({ env: augmentedEnv, repoRoot });

  if (target === 'claude') {
    const toolsDir = resolve(repoRoot, DEFAULT_TOOLS_SUBDIR);
    await mkdir(toolsDir, { recursive: true });
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const result = await runSpawnCaptured(
      npmCmd,
      ['install', '--prefix', toolsDir, '--no-audit', '--no-fund', '@anthropic-ai/claude-code'],
      { cwd: repoRoot, env: augmentedEnv, shell: useShell, timeoutMs: 180_000 },
    );
    const binName = process.platform === 'win32' ? 'claude.cmd' : 'claude';
    const binaryPath = resolve(toolsDir, 'node_modules', '.bin', binName);
    return {
      ok: true,
      target,
      output: result.output,
      binaryPath: existsSync(binaryPath) ? binaryPath : null,
    };
  }

  const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const result = await runSpawnCaptured(
    npxCmd,
    ['playwright', 'install', 'chromium'],
    { cwd: repoRoot, env: augmentedEnv, shell: useShell, timeoutMs: 300_000 },
  );
  return {
    ok: true,
    target,
    output: result.output,
    binaryPath: await resolvePlaywrightChromiumPath(),
  };
}
