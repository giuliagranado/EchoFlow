import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createAcceptanceServer } from './acceptance-server.mjs';
import { gradeDesktopAutonomous } from './grade-desktop-autonomous.mjs';
import { normalizeEvents } from './grade-autonomous.mjs';
import { withAgyEntry, agyConfigPath } from './harness-autonomous.mjs';

// Claude Code / Antigravity drive the REAL desktop through echoflow `desktop` (MVP-12/13).
// The fixture page is observed from outside via Playwright; the model only gets screenshots.
const args = process.argv.slice(2);
const hi = args.indexOf('--harness');
// --replay task.json: no model; scripts/task.mjs replays a recorded procedure (PDF-28) under the same outer observer.
const ri = args.indexOf('--replay');
const replayTask = ri >= 0 ? resolve(args.splice(ri, 2)[1]) : null;
const harness = replayTask ? 'replay' : hi >= 0 ? args.splice(hi, 2)[1] : undefined;
if (!replayTask && !['claude', 'agy'].includes(harness)) throw new Error('Usage: harness-desktop-autonomous.mjs --harness claude|agy | --replay task.json [outDir]');
if (!['win32', 'linux'].includes(process.platform)) throw new Error('Desktop runner supports Windows and Ubuntu only');
const root = fileURLToPath(new URL('../', import.meta.url));
const dir = resolve(args[0] ?? `artifacts/${harness}-desktop-autonomous-${Date.now()}`);
await mkdir(dirname(dir), { recursive: true });
await mkdir(dir); // Refuse reused evidence.
const workDir = resolve(dir, 'workspace'); await mkdir(workDir);
const auditDir = resolve(dir, 'desktop'); await mkdir(auditDir);
const observations = [], events = [], downloads = [], downloadErrors = [];
const report = { timestamp: new Date().toISOString(), platform: process.platform, node: process.version,
  harness, harnessVersion: null, model: null, autonomousModel: !replayTask, desktopInput: true, success: false };
const fixture = createAcceptanceServer();
let browser, child, timer, output = '', errors = '';
try {
  fixture.listen(0, '127.0.0.1'); await once(fixture, 'listening');
  const url = `http://127.0.0.1:${fixture.address().port}/desktop`;
  browser = await chromium.launch({ headless: false, args: ['--start-maximized'] });
  const context = await browser.newContext({ acceptDownloads: true, viewport: null });
  await context.route('**/*', route => new URL(route.request().url()).origin === new URL(url).origin ? route.continue() : route.abort());
  const page = await context.newPage();
  await page.exposeFunction('echoFlowObservation', state => observations.push({ timestamp: new Date().toISOString(), ...state }));
  await page.goto(url, { waitUntil: 'load' });
  await page.evaluate(() => {
    const read = kind => window.echoFlowObservation({ kind, value: document.querySelector('#message').value,
      success: document.querySelector('#result').dataset.success, result: document.querySelector('#result').textContent });
    document.querySelector('#task').addEventListener('submit', () => { void read('confirmed'); });
    document.querySelector('#task').addEventListener('reset', () => { setTimeout(() => { void read('reset'); }, 0); });
  });
  page.on('download', download => {
    downloads.push((async () => {
      if (download.url() !== new URL('/sample.csv', url).href) throw new Error('Unexpected download URL');
      const path = resolve(dir, 'echoflow-sample.csv'); await download.saveAs(path);
      const bytes = await readFile(path);
      observations.push({ kind: 'download', timestamp: new Date().toISOString(), sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length });
    })().catch(error => { downloadErrors.push(String(error)); }));
  });
  if (process.platform === 'win32') {
    // Primary monitor, maximized and topmost: Windows foreground lock would otherwise leave it behind other apps.
    const cdp = await context.newCDPSession(page);
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'maximized' } });
    const title = `EchoFlow-fixture-${process.pid}-${Date.now()}`;
    await page.evaluate(t => { document.title = t; }, title);
    execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
      fileURLToPath(new URL('./desktop/win-raise.ps1', import.meta.url)), '-Title', title], { stdio: 'pipe' });
  } else {
    await page.evaluate(() => document.documentElement.requestFullscreen()).catch(() => {});
    await page.bringToFront();
  }
  const env = { ECHOFLOW_DESKTOP: '1', ECHOFLOW_AUDIT_DIR: auditDir, ECHOFLOW_HARNESS: `${harness}-desktop` };
  for (const key of ['DISPLAY', 'WAYLAND_DISPLAY', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR', 'XDG_SESSION_TYPE', 'ECHOFLOW_PYTHON']) if (process.env[key]) env[key] = process.env[key];
  const server = { command: process.execPath, args: [resolve(root, 'dist/index.js')] };
  const os = process.platform === 'win32' ? 'Windows' : 'Ubuntu';
  const toolRef = harness === 'agy' ? 'the echoflow MCP server desktop tool (call_mcp_tool ServerName echoflow, ToolName desktop)' : 'the echoflow desktop MCP tool';
  const consent = process.platform === 'win32' ? 'On Windows open starts control immediately (no dialog); the fixture is maximized on monitor 0.'
    : 'open requests the Ubuntu portal permission; the human may accept that system dialog, but must not perform the task.';
  const prompt = `This is a real-desktop EchoFlow acceptance run on ${os}, not a coding task. Use ONLY ${toolRef}. Do not use shell, file tools, built-in browser tools, web search, other MCP servers or subagents. The visible local EchoFlow fixture is already open. Goal: fill its confirmation field with exactly EchoFlow OK, confirm and observe the visible success, download the sample CSV using its visible link, then reset and observe the empty initial state. Finally stop the desktop session. Choose coordinates and actions from the screenshots you receive; no selectors or predetermined coordinates are supplied. ${consent} Use list_monitors and select_monitor only if the fixture is not on the selected screen. Stay within the fixture window; if it is not visible, stop and report honestly. Click the intended field before typing. Do not open other apps/sites or interact with personal desktop content. Summarize only what you observed. The outer harness independently verifies the form, download bytes and reset.`;
  await writeFile(resolve(dir, 'prompt.txt'), prompt);
  const bin = process.env[`ECHOFLOW_${harness.toUpperCase()}_BIN`] ?? harness;
  report.harnessVersion = replayTask ? 'task-replay' : execFileSync(bin, ['--version'], { encoding: 'utf8' }).trim();
  const run = async cmdArgs => {
    child = spawn(bin, cmdArgs, { cwd: workDir, stdio: ['ignore', 'pipe', 'pipe'] });
    timer = setTimeout(() => { report.timedOut = true; child.kill(); }, 300000);
    child.stderr.on('data', d => { errors = (errors + d).slice(-12000); });
    createInterface({ input: child.stdout }).on('line', line => { output += line + '\n'; try { events.push(JSON.parse(line)); } catch {} });
    const [code] = await once(child, 'close'); return code;
  };
  if (replayTask) {
    report.model = null;
    child = spawn(process.execPath, [resolve(root, 'scripts/task.mjs'), 'replay', replayTask], { cwd: root, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stderr.on('data', d => { errors = (errors + d).slice(-12000); });
    child.stdout.on('data', d => { output += d; });
    timer = setTimeout(() => { report.timedOut = true; child.kill(); }, 300000);
    [report.exitCode] = await once(child, 'close');
  } else if (harness === 'claude') {
    const mcpConfig = resolve(dir, 'mcp-config.json');
    await writeFile(mcpConfig, JSON.stringify({ mcpServers: { echoflow: { ...server, env } } }));
    report.model = process.env.ECHOFLOW_CLAUDE_MODEL ?? 'sonnet';
    report.exitCode = await run(['-p', prompt, '--mcp-config', mcpConfig, '--strict-mcp-config', '--tools', '',
      '--allowedTools', 'mcp__echoflow__desktop', '--permission-mode', 'dontAsk', '--no-session-persistence',
      '--output-format', 'stream-json', '--verbose', '--model', report.model]);
  } else {
    report.model = process.env.ECHOFLOW_AGY_MODEL ?? null;
    // Global agy config gets ECHOFLOW_DESKTOP=1 only for this run; restored byte-for-byte in withAgyEntry's finally.
    report.exitCode = await withAgyEntry(agyConfigPath(),
      () => execFileSync(bin, ['mcp', 'add', ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), 'echoflow', '--', server.command, ...server.args], { stdio: 'ignore' }),
      () => run(['-p', prompt, '--output-format', 'stream-json', '--dangerously-skip-permissions',
        ...(report.model ? ['--model', report.model] : [])]));
  }
  await page.evaluate(() => new Promise(r => setTimeout(r, 50))).catch(() => {});
  await Promise.all(downloads);
  if (downloadErrors.length) throw new Error(downloadErrors.join('; '));
  const result = events.find(e => e.type === 'result' || e.event === 'result');
  report.model = events.find(e => e.type === 'system' && e.subtype === 'init')?.model ?? report.model;
  report.usage = result?.usage ?? result?.result?.usage ?? null;
  if (result?.total_cost_usd != null) report.costUsd = result.total_cost_usd;
} catch (error) { report.error = String(error); }
finally {
  clearTimeout(timer); child?.kill();
  await browser?.close().catch(() => {});
  await new Promise(r => fixture.close(r));
  await writeFile(resolve(dir, 'events.jsonl'), output);
  await writeFile(resolve(dir, 'stderr.txt'), errors);
  await writeFile(resolve(dir, 'observations.json'), JSON.stringify(observations, null, 2));
  const text = await readFile(resolve(auditDir, 'desktop.jsonl'), 'utf8').catch(() => '');
  const records = text.trim().split('\n').filter(Boolean).map(JSON.parse);
  const bytes = await readFile(resolve(dir, 'echoflow-sample.csv')).catch(() => null);
  const screenshots = [];
  for (const file of new Set(records.filter(r => r.ok && r.after).map(r => r.after))) {
    if (basename(file) !== file) continue;
    const data = await readFile(resolve(auditDir, file)).catch(() => null);
    const validPng = Boolean(data && data.length > 24 && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])));
    screenshots.push({ file, validPng, width: validPng ? data.readUInt32BE(16) : null, height: validPng ? data.readUInt32BE(20) : null,
      sha256: data ? createHash('sha256').update(data).digest('hex') : null });
  }
  const grade = gradeDesktopAutonomous({ records, observations, bytes, events, exitCode: report.exitCode, screenshots, harness: replayTask ? 'codex' : harness });
  if (replayTask) {
    // Model criteria do not apply; success = replay exited 0 and the outer observer saw every outcome.
    const { formConfirmed, exactDownload, resetObserved } = grade.criteria;
    Object.assign(report, { criteria: { replayExited: report.exitCode === 0, formConfirmed, exactDownload, resetObserved }, steps: records.length, latency: grade.latency });
    report.success = Object.values(report.criteria).every(Boolean);
  } else Object.assign(report, grade);
  if (report.error || report.timedOut) report.success = false;
  report.screenshots = screenshots;
  if (!replayTask) await writeFile(resolve(dir, 'trace-summary.jsonl'), normalizeEvents(events, harness, 'desktop').trace.map(t => JSON.stringify(t) + '\n').join(''));
  await writeFile(resolve(dir, 'report.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify({ success: report.success, report: resolve(dir, 'report.json'), criteria: report.criteria, error: report.error }));
if (!report.success) process.exitCode = 1;
