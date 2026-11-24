import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { createAcceptanceServer } from './acceptance-server.mjs';
import { prepareDesktopScenario } from './desktop-autonomous-scenario.mjs';
import { gradeDualHarnessDesktop, gradeHarnessDesktop } from './grade-harness-desktop.mjs';
import { parseJsonlSafe } from './jsonl.mjs';

const PNG_MAGIC = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const canonicalArgs = a => JSON.stringify(Object.fromEntries(Object.entries(a ?? {}).sort(([k1], [k2]) => k1.localeCompare(k2))));

/** Builds the environment variables passed to the EchoFlow desktop MCP server under Claude Code. */
export function buildClaudeDesktopEnv({ baseEnv = process.env, platform = process.platform, auditDir } = {}) {
  const env = {
    ECHOFLOW_DESKTOP: '1',
    ECHOFLOW_BROWSER: '0',
    ECHOFLOW_AUDIT_DIR: auditDir,
    ECHOFLOW_HARNESS: 'claude-code-desktop',
  };
  const forwarded = platform === 'win32'
    ? ['SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PATH', 'PATHEXT', 'ECHOFLOW_POWERSHELL', 'ECHOFLOW_SESSION_MS']
    : ['DISPLAY', 'WAYLAND_DISPLAY', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR', 'XDG_SESSION_TYPE', 'ECHOFLOW_PYTHON', 'ECHOFLOW_SESSION_MS'];
  for (const key of forwarded) {
    if (baseEnv[key]) env[key] = baseEnv[key];
  }
  return env;
}

/** Builds the strict MCP JSON configuration for Claude Code (`--mcp-config`). */
export function buildClaudeMcpConfig({
  rootDir = fileURLToPath(new URL('../', import.meta.url)),
  auditDir,
  baseEnv = process.env,
  platform = process.platform,
  nodeBin = process.execPath,
} = {}) {
  return {
    mcpServers: {
      echoflow: {
        command: nodeBin,
        args: [resolve(rootDir, 'dist', 'index.js')],
        env: buildClaudeDesktopEnv({ baseEnv, platform, auditDir }),
      },
    },
  };
}

/** Builds the non-interactive Claude Code CLI arguments restricting tools exclusively to EchoFlow desktop MCP. */
export function buildClaudeCliArgs({ mcpConfigPath, allowedTool = 'mcp__echoflow__desktop', model } = {}) {
  const args = [
    '-p',
    '--verbose',
    '--output-format',
    'stream-json',
    '--no-session-persistence',
    '--strict-mcp-config',
    '--mcp-config',
    mcpConfigPath,
    '--tools',
    '',
    '--allowedTools',
    allowedTool,
    '--permission-mode',
    'dontAsk',
  ];
  if (model) args.push('--model', model);
  return args;
}

/** Builds the prompt for autonomous Claude Code desktop execution. */
export function buildClaudeDesktopPrompt({ dual = false, platform = process.platform } = {}) {
  const osLabel = platform === 'win32' ? 'Windows' : 'Ubuntu';
  const consentNote = platform === 'win32'
    ? 'Call action="open" FIRST before list_monitors, select_monitor, or any other action to enumerate screens and get the initial screenshot.'
    : 'Always call action="open" FIRST before list_monitors, select_monitor, or any other action; open triggers the Ubuntu portal dialog and returns the authorized monitors list and initial screenshot. Human interaction is limited to accepting the Ubuntu portal permission dialog; the human will not perform the task.';
  const scope = dual
    ? `This is a real two-monitor EchoFlow acceptance run on ${osLabel}, not a coding task. Two local fixture windows are already visible, one on EACH physical monitor, labelled with their screen connector names. Goal: in BOTH windows separately, fill the confirmation field with exactly EchoFlow OK, confirm and observe the visible success, download that window's sample CSV through its visible link, then reset and observe the empty initial state. Finally call action="stop" on mcp__echoflow__desktop. A monitor ID is session-local; coordinates belong to its screenshot.`
    : `This is a real-desktop EchoFlow acceptance run on ${osLabel}, not a coding task. The visible local EchoFlow fixture is already open. Goal: fill its confirmation field with exactly EchoFlow OK, confirm and observe the visible success, download the sample CSV using its visible link, then reset and observe the empty initial state. Finally call action="stop" on mcp__echoflow__desktop.`;

  return `${scope} Use ONLY mcp__echoflow__desktop. Do not use shell, file tools, browsers/DOM tools, web search, other MCP servers or subagents. ${consentNote} Choose your own actions and coordinates from the screenshots you receive; none are predetermined. Selecting a monitor does not focus a window: click the intended field before typing. Note that clicking the CSV download link in Chromium may open a download popup/bubble that absorbs the first click on the Reiniciar button; verify the screenshot after clicking Reiniciar and click Reiniciar a second time if the status has not returned to "Aguardando confirmação". Stay within the fixture window(s); if a fixture is not visible, stop and report honestly. Do not move windows, open other apps/sites or interact with personal content. Do not read artifacts or claim you verified file bytes; the outer observer checks outcomes independently. Finish with a concise truthful summary of what you observed.`;
}

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const WIN_EXT_PRIORITY = ['.exe', '.cmd', '.bat', '.com'];

/** Selects the best match from `where`/`which` output, preferring Windows executables over extensionless POSIX shims. */
export function pickWhereMatch(stdout, platform = process.platform) {
  const lines = String(stdout ?? '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (lines.length === 0) return null;
  if (platform === 'win32') {
    for (const ext of WIN_EXT_PRIORITY) {
      const hit = lines.find(l => l.toLowerCase().endsWith(ext));
      if (hit) return hit;
    }
  }
  return lines[0];
}

function parseSemverTuple(name) {
  const m = String(name ?? '').match(/^v?(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
}

function listNvmBinDirs(homeDir) {
  const root = join(homeDir, '.nvm', 'versions', 'node');
  if (!existsSync(root)) return [];
  try {
    return readdirSync(root)
      .sort((a, b) => {
        const av = parseSemverTuple(a);
        const bv = parseSemverTuple(b);
        for (let i = 0; i < 3; i++) {
          if (bv[i] !== av[i]) return bv[i] - av[i];
        }
        return b.localeCompare(a);
      })
      .map(ver => join(root, ver, 'bin'));
  } catch {
    return [];
  }
}

function findInNpxCache(homeDir, names) {
  const npxCache = join(homeDir, '.npm', '_npx');
  if (!existsSync(npxCache)) return null;
  try {
    for (const entry of readdirSync(npxCache)) {
      for (const name of names) {
        const candidate = join(npxCache, entry, 'node_modules', '.bin', name);
        if (existsSync(candidate)) return candidate;
      }
    }
  } catch {}
  return null;
}

function resolveCandidateDirs({ name, env, homeDir, platform, toolsDir, extraWinDirs = [], extraLinuxHomeDirs = [], extraLinuxSystemDirs = [] }) {
  const dirs = [];
  if (toolsDir) dirs.push(join(toolsDir, 'node_modules', '.bin'));
  if (platform === 'win32') {
    dirs.push(
      ...extraWinDirs,
      join(homeDir, '.local', 'bin'),
      join(homeDir, 'scoop', 'shims'),
      join(homeDir, '.volta', 'bin'),
    );
    if (env.APPDATA) dirs.push(join(env.APPDATA, 'npm'));
    if (env.LOCALAPPDATA) dirs.push(join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'));
  } else {
    dirs.push(
      ...extraLinuxHomeDirs,
      join(homeDir, '.local', 'bin'),
      join(homeDir, '.npm-global', 'bin'),
      join(homeDir, '.volta', 'bin'),
      ...listNvmBinDirs(homeDir),
    );
    if ((env.PATH ?? '').trim()) {
      dirs.push('/usr/local/bin', ...extraLinuxSystemDirs);
    }
  }
  const names = platform === 'win32'
    ? [`${name}.exe`, `${name}.cmd`, `${name}.bat`, name]
    : [name];
  const candidates = [];
  for (const dir of dirs) {
    for (const n of names) candidates.push(join(dir, n));
  }
  return { candidates, npxNames: platform === 'win32' ? [`${name}.cmd`, `${name}.exe`, name] : [name] };
}

function resolveCliBinary({
  name,
  overrideEnvKey,
  env = process.env,
  homeDir = homedir(),
  platform = process.platform,
  toolsDir,
  extraWinDirs = [],
  extraLinuxHomeDirs = [],
  extraLinuxSystemDirs = [],
  errorMsg,
}) {
  if (env[overrideEnvKey]) {
    return { command: env[overrideEnvKey], prefixArgs: [] };
  }
  const effectiveToolsDir = toolsDir !== undefined
    ? toolsDir
    : (env === process.env && homeDir === homedir() ? resolve(REPO_ROOT, 'artifacts', 'tools') : null);

  const hasPath = Boolean((env.PATH ?? env.Path ?? '').trim());
  if (hasPath) {
    const locator = platform === 'win32' ? 'where' : 'which';
    try {
      const stdout = execFileSync(locator, [name], {
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      });
      const found = pickWhereMatch(stdout, platform);
      if (found) return { command: found, prefixArgs: [] };
    } catch {}
  }

  const { candidates, npxNames } = resolveCandidateDirs({
    name,
    env,
    homeDir,
    platform,
    toolsDir: effectiveToolsDir,
    extraWinDirs,
    extraLinuxHomeDirs,
    extraLinuxSystemDirs,
  });
  for (const candidate of candidates) {
    if (existsSync(candidate)) return { command: candidate, prefixArgs: [] };
  }
  const npxFound = findInNpxCache(homeDir, npxNames);
  if (npxFound) return { command: npxFound, prefixArgs: [] };
  throw new Error(errorMsg);
}

/** Resolves the Claude Code executable from env override, PATH, standard install dirs, artifacts/tools, or local npx cache. */
export function resolveClaudeBinary({ env = process.env, homeDir = homedir(), platform = process.platform, toolsDir } = {}) {
  return resolveCliBinary({
    name: 'claude',
    overrideEnvKey: 'ECHOFLOW_CLAUDE_BIN',
    env,
    homeDir,
    platform,
    toolsDir,
    extraWinDirs: [
      join(homeDir, '.claude', 'local'),
      join(homeDir, '.claude', 'bin'),
      ...(env.LOCALAPPDATA ? [join(env.LOCALAPPDATA, 'Programs', 'claude-code')] : []),
    ],
    extraLinuxHomeDirs: [
      join(homeDir, '.claude', 'local'),
      join(homeDir, '.claude', 'bin'),
    ],
    errorMsg: 'Claude Code CLI not found in ECHOFLOW_CLAUDE_BIN, PATH, standard install paths, or ~/.npm/_npx cache',
  });
}

/** Resolves the Antigravity CLI (agy) executable from env override, PATH, standard install dirs, artifacts/tools, or npx cache. */
export function resolveAgyBinary({ env = process.env, homeDir = homedir(), platform = process.platform, toolsDir } = {}) {
  return resolveCliBinary({
    name: 'agy',
    overrideEnvKey: 'ECHOFLOW_AGY_BIN',
    env,
    homeDir,
    platform,
    toolsDir,
    extraWinDirs: [
      join(homeDir, '.gemini', 'bin'),
      join(homeDir, '.gemini', 'antigravity', 'bin'),
      ...(env.APPDATA ? [join(env.APPDATA, 'Antigravity', 'bin')] : []),
    ],
    extraLinuxHomeDirs: [
      join(homeDir, '.gemini', 'bin'),
      join(homeDir, '.gemini', 'antigravity', 'bin'),
    ],
    extraLinuxSystemDirs: ['/opt/antigravity/bin'],
    errorMsg: 'Antigravity CLI (agy) not found in ECHOFLOW_AGY_BIN, PATH, ~/.gemini/bin, or ~/.local/bin',
  });
}

/** Resolves a harness executable ('claude' | 'agy' | other) with graceful fallback to the bare command name. */
export function resolveHarnessBinary(harness, options = {}) {
  const env = options.env ?? process.env;
  if (harness === 'claude') {
    try { return resolveClaudeBinary(options); } catch { return { command: env.ECHOFLOW_CLAUDE_BIN ?? 'claude', prefixArgs: [] }; }
  }
  if (harness === 'agy') {
    try { return resolveAgyBinary(options); } catch { return { command: env.ECHOFLOW_AGY_BIN ?? 'agy', prefixArgs: [] }; }
  }
  const envKey = `ECHOFLOW_${String(harness ?? '').toUpperCase()}_BIN`;
  return { command: env[envKey] ?? harness, prefixArgs: [] };
}

/** Extracts tool calls, results, usage, and final result event from Claude Code stream-json lines. */
export function extractClaudeStreamSummary(events = []) {
  const rawCalls = [];
  const resultsById = new Map();
  let resultEvent = null;

  for (const event of events) {
    if (!event || typeof event !== 'object') continue;
    if (event.type === 'assistant' && Array.isArray(event.message?.content)) {
      for (const block of event.message.content) {
        if (block?.type === 'tool_use') {
          rawCalls.push({
            id: block.id ?? null,
            name: block.name ?? '',
            input: block.input ?? {},
          });
        }
      }
    } else if (event.type === 'user' && Array.isArray(event.message?.content)) {
      for (const block of event.message.content) {
        if (block?.type === 'tool_result' && block.tool_use_id) {
          resultsById.set(block.tool_use_id, {
            isError: Boolean(block.is_error),
          });
        }
      }
    } else if (event.type === 'result') {
      resultEvent = event;
    }
  }

  const calls = rawCalls.map(call => {
    const res = call.id ? resultsById.get(call.id) : undefined;
    return {
      ...call,
      hasResult: Boolean(res),
      isError: res ? res.isError : false,
    };
  });

  return {
    calls,
    resultEvent,
    usage: resultEvent?.usage ?? null,
    totalCostUsd: typeof resultEvent?.total_cost_usd === 'number' ? resultEvent.total_cost_usd : null,
  };
}

/** Grades a single-monitor autonomous Claude Code desktop run using stream-json + outer observer + audit logs. */
export function gradeClaudeDesktopAutonomous({
  records = [],
  observations = [],
  bytes = null,
  events = [],
  exitCode,
  screenshots = [],
  harness = 'claude-code-desktop',
} = {}) {
  const base = gradeHarnessDesktop({ records, observations, bytes, screenshots, harness });
  const { calls, resultEvent } = extractClaudeStreamSummary(events);
  const successfulCalls = calls.filter(c => c.hasResult && !c.isError);
  const successfulAudit = records.filter(r => r.ok === true);

  const criteria = {
    modelExitedSuccessfully: exitCode === 0 && Boolean(resultEvent) && resultEvent.subtype === 'success' && resultEvent.is_error !== true,
    ...base.criteria,
    auditedModelActions: successfulAudit.length > 0
      && successfulAudit.length === successfulCalls.length
      && successfulAudit.every((r, i) => canonicalArgs(successfulCalls[i].input) === canonicalArgs(r.params)),
    modelStoppedSession: base.criteria.sessionStopped && successfulCalls.some(c => c.input?.action === 'stop'),
    onlyDesktopTools: calls.length > 0 && calls.every(c => c.name === 'mcp__echoflow__desktop'),
  };

  return {
    success: Object.values(criteria).every(Boolean),
    criteria,
    mcpCalls: successfulCalls.length,
    failedMcpCalls: calls.filter(c => c.isError).length,
    steps: records.length,
    failedOpenAttempts: base.failedOpenAttempts,
    latency: base.latency,
  };
}

/** Grades a dual-monitor autonomous Claude Code desktop run across two independent fixtures and streams. */
export function gradeDualClaudeDesktopAutonomous({ fixtures = [], bytesByFixture = {}, observations = [], ...proof } = {}) {
  const base = gradeDualHarnessDesktop({ fixtures, bytesByFixture, observations, ...proof });
  const results = fixtures.map(f => gradeClaudeDesktopAutonomous({
    ...proof,
    observations: observations.filter(o => o.fixture === f.id),
    bytes: bytesByFixture[f.id] ?? null,
  }));
  const perFixture = fixtures.map((f, i) => ({ id: f.id, success: results[i].success, criteria: results[i].criteria }));
  const criteria = {
    ...base.criteria,
    bothFixturesPassed: perFixture.length === 2 && perFixture.every(f => f.success),
  };

  return {
    success: Object.values(criteria).every(Boolean),
    criteria,
    perFixture,
    mcpCalls: results[0]?.mcpCalls ?? 0,
    failedMcpCalls: results[0]?.failedMcpCalls ?? 0,
    steps: (proof.records ?? []).length,
    failedOpenAttempts: results[0]?.failedOpenAttempts ?? 0,
    latency: results[0]?.latency ?? null,
  };
}

/** Returns Playwright launch options appropriate for single or dual monitor acceptance on Linux or Windows. */
export function buildClaudeBrowserLaunchOptions({ dual = false, platform = process.platform } = {}) {
  if (platform === 'linux') {
    return {
      headless: false,
      args: dual ? ['--ozone-platform=x11', '--window-size=1000,650'] : ['--start-maximized'],
    };
  }
  return {
    headless: false,
    args: dual ? ['--window-size=1000,650'] : ['--start-maximized'],
  };
}

function killProcessTree(child) {
  if (!child?.pid) return;
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      process.kill(-child.pid, 'SIGKILL');
    }
  } catch {
    try { child.kill('SIGKILL'); } catch {}
  }
}

export async function runClaudeDesktopAutonomous() {
  if (process.platform !== 'linux' && process.platform !== 'win32') {
    throw new Error(`Unsupported platform for Claude Code desktop acceptance: ${process.platform}`);
  }
  const dual = process.env.ECHOFLOW_DUAL_MONITOR === '1';
  const root = fileURLToPath(new URL('../', import.meta.url));
  const dir = resolve(process.argv[2] ?? `artifacts/claude-desktop-${dual ? 'dual-' : ''}autonomous-${Date.now()}`);
  await mkdir(dirname(dir), { recursive: true });
  await mkdir(dir); // Refuse reused evidence.
  const workDir = resolve(dir, 'workspace');
  const auditDir = resolve(dir, 'desktop');
  await mkdir(workDir);
  await mkdir(auditDir);

  const observations = [];
  const events = [];
  const downloads = [];
  const downloadErrors = [];
  const report = {
    timestamp: new Date().toISOString(),
    platform: process.platform,
    node: process.version,
    harness: 'claude-code-desktop',
    toolRestrictionVerifiedByCliTrace: true,
    autonomousModel: true,
    desktopInput: true,
    dualMonitor: dual,
    success: false,
  };

  const fixture = createAcceptanceServer();
  let browser;
  let child;
  let timer;
  let lines;
  let output = '';
  let errors = '';
  let scenario = { pages: [], fixtures: [] };
  let cancelled = false;
  const disconnect = () => killProcessTree(child);
  const abort = () => { cancelled = true; disconnect(); };
  process.on('SIGINT', abort);
  process.on('SIGTERM', abort);

  try {
    fixture.listen(0, '127.0.0.1');
    await once(fixture, 'listening');
    const url = `http://127.0.0.1:${fixture.address().port}/desktop`;
    browser = await chromium.launch(buildClaudeBrowserLaunchOptions({ dual, platform: process.platform }));
    scenario = await prepareDesktopScenario({ browser, url, dir, dual, observations, downloads, downloadErrors });
    report.fixtures = scenario.fixtures;

    const mcpConfigPath = resolve(dir, 'mcp-config.json');
    await writeFile(mcpConfigPath, JSON.stringify(buildClaudeMcpConfig({ rootDir: root, auditDir }), null, 2));
    const prompt = buildClaudeDesktopPrompt({ dual, platform: process.platform });
    await writeFile(resolve(dir, 'prompt.txt'), prompt);

    const claudeBin = resolveClaudeBinary();
    report.claudeVersion = execFileSync(claudeBin.command, [...claudeBin.prefixArgs, '--version'], { encoding: 'utf8' }).trim();

    if (process.platform === 'linux') {
      console.log(dual
        ? 'Claude Code iniciando nas DUAS telas. Autorize ambas e interação remota no Ubuntu; depois deixe os controles livres.'
        : 'Claude Code iniciando. Autorize um monitor e interação remota no Ubuntu; depois deixe os controles livres.');
    } else {
      console.log(dual
        ? 'Claude Code starting on TWO monitors on Windows. Leave mouse and keyboard idle until completion.'
        : 'Claude Code starting on Windows. Leave mouse and keyboard idle until completion.');
    }

    const args = [
      ...claudeBin.prefixArgs,
      ...buildClaudeCliArgs({ mcpConfigPath, model: process.env.ECHOFLOW_CLAUDE_MODEL }),
    ];
    if (cancelled) throw new Error('Cancelled before model start');
    child = spawn(claudeBin.command, args, {
      cwd: workDir,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    const timeoutMs = Number(process.env.ECHOFLOW_TIMEOUT_MS ?? (dual ? 360000 : 240000));
    timer = setTimeout(() => { report.timedOut = true; disconnect(); }, timeoutMs);
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
    child.stderr.on('data', b => { errors = (errors + b).slice(-12000); });
    lines = createInterface({ input: child.stdout });
    lines.on('line', line => {
      output += line + '\n';
      try {
        const event = JSON.parse(line);
        events.push(event);
      } catch {}
    });

    const [exitCode] = await once(child, 'close');
    report.exitCode = exitCode;
    await Promise.all(scenario.pages.map(page => page.evaluate(() => new Promise(r => setTimeout(r, 50))).catch(() => {})));
    await Promise.all(scenario.fixtures.map(f => f.getFinalBounds?.()));
    await Promise.all(downloads);
    if (downloadErrors.length) throw new Error(downloadErrors.join('; '));
    const summary = extractClaudeStreamSummary(events);
    report.usage = summary.usage;
    report.totalCostUsd = summary.totalCostUsd;
  } catch (error) {
    report.error = String(error);
  } finally {
    clearTimeout(timer);
    lines?.close();
    disconnect();
    await browser?.close().catch(() => {});
    await new Promise(r => fixture.close(r));
    process.off('SIGINT', abort);
    process.off('SIGTERM', abort);
    report.cancelled = cancelled;
    await writeFile(resolve(dir, 'events.jsonl'), output);
    await writeFile(resolve(dir, 'stderr.txt'), errors);
    await writeFile(resolve(dir, 'observations.json'), JSON.stringify(observations, null, 2));

    const text = await readFile(resolve(auditDir, 'desktop.jsonl'), 'utf8').catch(() => '');
    const records = parseJsonlSafe(text);
    const screenshots = [];
    for (const file of new Set(records.filter(r => r.ok && r.after).map(r => r.after))) {
      if (basename(file) !== file) continue;
      const data = await readFile(resolve(auditDir, file)).catch(() => null);
      const validPng = Boolean(data && data.length > 24 && data.subarray(0, 8).equals(PNG_MAGIC));
      screenshots.push({
        file,
        validPng,
        width: validPng ? data.readUInt32BE(16) : null,
        height: validPng ? data.readUInt32BE(20) : null,
        sha256: data ? createHash('sha256').update(data).digest('hex') : null,
      });
    }
    const proof = { records, observations, events, exitCode: report.exitCode, screenshots, harness: 'claude-code-desktop' };
    if (dual) {
      const bytesByFixture = Object.fromEntries(await Promise.all(
        scenario.fixtures.map(async f => [f.id, await readFile(resolve(dir, f.filename)).catch(() => null)])));
      Object.assign(report, gradeDualClaudeDesktopAutonomous({ ...proof, fixtures: scenario.fixtures, bytesByFixture }));
    } else {
      const bytes = await readFile(resolve(dir, 'echoflow-sample.csv')).catch(() => null);
      Object.assign(report, gradeClaudeDesktopAutonomous({ ...proof, bytes }));
    }
    if (report.error || report.cancelled || report.timedOut) report.success = false;
    report.openState = records.find(r => r.ok && r.action === 'open')?.result ?? null;
    report.screenshots = screenshots;
    await writeFile(resolve(dir, 'report.json'), JSON.stringify(report, null, 2));
  }

  console.log(JSON.stringify({ success: report.success, report: resolve(dir, 'report.json'), criteria: report.criteria, error: report.error }));
  if (!report.success) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runClaudeDesktopAutonomous();
}
