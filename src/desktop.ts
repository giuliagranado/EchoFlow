import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

const keyName = z.string().refine(k => /^[a-zA-Z0-9]$/.test(k) || ['Enter','Tab','Escape','Backspace','Delete','Left','Up','Right','Down','Home','End','Control','Shift','Alt','Space'].includes(k), 'Unsupported key');
const stepActionEnum = z.enum(['move','move_relative','click','double_click','right_click','click_mark','mouse_down','mouse_up','type','key','key_down','key_up','scroll','drag','wait','watch_roi']);
const rectSchema = z.object({
  x: z.number().int().nonnegative(),
  y: z.number().int().nonnegative(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});
const stepExpectSchema = z.object({
  kind: z.literal('window_title_contains'),
  text: z.string().min(1).max(200),
});

function validateSingleActionFields(
  a: {
    action: string;
    monitor?: number;
    toMonitor?: number;
    x?: number;
    y?: number;
    toX?: number;
    toY?: number;
    text?: string;
    keys?: string[];
    button?: 'left' | 'middle' | 'right';
    dx?: number;
    dy?: number;
    ms?: number;
    window?: string;
    marks?: boolean;
    mark?: number;
    crop?: z.infer<typeof rectSchema>;
    roi?: z.infer<typeof rectSchema>;
    timeoutMs?: number;
    minChangedPct?: number;
    holdKeys?: string[];
  },
  ctx: z.RefinementCtx,
) {
  const required: string[] = ['move','click','double_click','right_click','drag'].includes(a.action) ? ['x','y'] : [];
  if (a.action === 'drag') required.push('toX','toY');
  if (a.action === 'move_relative') required.push('dx','dy');
  if (a.action === 'select_monitor') required.push('monitor');
  if (a.action === 'click_mark') required.push('mark');
  if (['mouse_down','mouse_up'].includes(a.action)) required.push('button');
  if (a.toMonitor !== undefined && a.action !== 'drag') ctx.addIssue({ code: 'custom', path: ['toMonitor'], message: 'toMonitor is only valid for drag' });
  if (a.button !== undefined && !['mouse_down','mouse_up'].includes(a.action)) ctx.addIssue({ code: 'custom', path: ['button'], message: 'button is only valid for mouse_down/mouse_up' });
  if (a.mark !== undefined && a.action !== 'click_mark') ctx.addIssue({ code: 'custom', path: ['mark'], message: 'mark is only valid for click_mark' });
  if (a.window !== undefined && a.action !== 'elements') ctx.addIssue({ code: 'custom', path: ['window'], message: 'window is only valid for elements' });
  if (a.marks !== undefined && a.action !== 'screenshot' && a.action !== 'elements') ctx.addIssue({ code: 'custom', path: ['marks'], message: 'marks is only valid for screenshot and elements' });
  if (a.crop !== undefined && a.action !== 'screenshot') ctx.addIssue({ code: 'custom', path: ['crop'], message: 'crop is only valid for screenshot' });
  if ((a.roi !== undefined || a.timeoutMs !== undefined || a.minChangedPct !== undefined || a.holdKeys !== undefined) && a.action !== 'watch_roi') {
    ctx.addIssue({ code: 'custom', path: ['roi'], message: 'roi/timeoutMs/minChangedPct/holdKeys are only valid for watch_roi' });
  }
  if (a.action === 'type') required.push('text');
  if (['key','key_down','key_up'].includes(a.action)) {
    required.push('keys');
    if (a.action !== 'key' && a.keys && a.keys.length !== 1) {
      ctx.addIssue({ code: 'custom', path: ['keys'], message: `${a.action} requires exactly 1 key` });
    }
  }
  if (a.action === 'scroll' && a.dx === undefined && a.dy === undefined) required.push('dy');
  for (const field of required) if (a[field as keyof typeof a] === undefined) ctx.addIssue({ code: 'custom', path: [field], message: `${a.action} requires ${field}` });
}

export const desktopStepSchema = z.object({
  action: stepActionEnum,
  monitor: z.number().int().nonnegative().optional(),
  toMonitor: z.number().int().nonnegative().optional(),
  x: z.number().finite().nonnegative().optional(), y: z.number().finite().nonnegative().optional(),
  toX: z.number().finite().nonnegative().optional(), toY: z.number().finite().nonnegative().optional(),
  text: z.string().max(1000).optional(), keys: z.array(keyName).min(1).max(4).optional(),
  button: z.enum(['left', 'middle', 'right']).optional(),
  dx: z.number().finite().min(-2000).max(2000).optional(), dy: z.number().finite().min(-2000).max(2000).optional(),
  ms: z.number().int().min(0).max(3000).optional(),
  mark: z.number().int().positive().optional(),
  grid: z.boolean().optional(),
  settleOnStable: z.boolean().optional(),
  roi: rectSchema.optional(),
  timeoutMs: z.number().int().min(50).max(5000).optional(),
  minChangedPct: z.number().min(0.1).max(100).optional(),
  holdKeys: z.array(keyName).max(4).optional(),
  pauseMs: z.number().int().min(0).max(1500).optional(),
  expect: stepExpectSchema.optional(),
}).superRefine((a, ctx) => validateSingleActionFields(a, ctx));

export const desktopSchema = z.object({
  action: z.enum(['open','screenshot','move','move_relative','click','double_click','right_click','mouse_down','mouse_up','type','key','key_down','key_up','scroll','drag','wait','watch_roi','close','stop','list_monitors','select_monitor','elements','click_mark','steps']),
  monitor: z.number().int().nonnegative().optional(),
  toMonitor: z.number().int().nonnegative().optional(),
  x: z.number().finite().nonnegative().optional(), y: z.number().finite().nonnegative().optional(),
  toX: z.number().finite().nonnegative().optional(), toY: z.number().finite().nonnegative().optional(),
  text: z.string().max(1000).optional(), keys: z.array(keyName).min(1).max(4).optional(),
  button: z.enum(['left', 'middle', 'right']).optional(),
  dx: z.number().finite().min(-2000).max(2000).optional(), dy: z.number().finite().min(-2000).max(2000).optional(),
  ms: z.number().int().min(0).max(5000).optional(),
  window: z.string().max(200).refine(s => s.trim().length > 0, 'window must not be empty').optional(),
  marks: z.boolean().optional(),
  mark: z.number().int().positive().optional(),
  format: z.enum(['png', 'jpeg']).optional(),
  quality: z.number().int().min(1).max(100).optional(),
  crop: rectSchema.optional(),
  grid: z.boolean().optional(),
  settleOnStable: z.boolean().optional(),
  roi: rectSchema.optional(),
  timeoutMs: z.number().int().min(50).max(5000).optional(),
  minChangedPct: z.number().min(0.1).max(100).optional(),
  holdKeys: z.array(keyName).max(4).optional(),
  steps: z.array(desktopStepSchema).min(1).max(5).optional(),
}).superRefine((a, ctx) => {
  if (a.action === 'steps') {
    if (!a.steps || a.steps.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['steps'], message: 'steps requires at least 1 step' });
      return;
    }
    let totalWait = 0;
    let targetMonitor = a.monitor;
    a.steps.forEach((step, idx) => {
      if (step.action === 'click_mark' && idx > 0) {
        ctx.addIssue({ code: 'custom', path: ['steps', idx, 'action'], message: 'click_mark is only allowed at index 0 of steps' });
      }
      if (step.monitor !== undefined) {
        if (targetMonitor === undefined) targetMonitor = step.monitor;
        else if (step.monitor !== targetMonitor) {
          ctx.addIssue({ code: 'custom', path: ['steps', idx, 'monitor'], message: 'All steps in a batch must target the same monitor' });
        }
      }
      totalWait += (step.ms ?? 0) + (step.pauseMs ?? 0);
    });
    if (totalWait > 4000) {
      ctx.addIssue({ code: 'custom', path: ['steps'], message: 'Total wait/pause time across steps must not exceed 4000ms' });
    }
    return;
  }
  if (a.steps !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['steps'], message: 'steps is only valid when action is steps' });
  }
  validateSingleActionFields(a, ctx);
});
type Reply = { ok: boolean; image?: string; error?: string; status?: string; captured?: boolean; workerTiming?: Record<string, unknown>; [key: string]: unknown };

function defaultDesktopWorker() {
  if (process.platform === 'win32') {
    return {
      command: process.env.ECHOFLOW_POWERSHELL ?? 'powershell.exe',
      args: [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        fileURLToPath(new URL('../scripts/desktop/windows.ps1', import.meta.url)),
      ],
    };
  }
  return {
    command: process.env.ECHOFLOW_PYTHON ?? '/usr/bin/python3',
    args: [fileURLToPath(new URL('../scripts/desktop/portal.py', import.meta.url))],
  };
}

function defaultLimits() {
  const envSessionMs = Number(process.env.ECHOFLOW_SESSION_MS);
  const sessionMs = Number.isFinite(envSessionMs) && envSessionMs > 0 ? envSessionMs : 300000;
  return { steps: 100, sessionMs, requestMs: 55000 };
}

export class DesktopSession {
  private child?: ChildProcessWithoutNullStreams;
  private pending?: { resolve: (r: Reply) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };
  private deadline?: NodeJS.Timeout;
  private operation?: symbol;
  private generation = 0;
  private steps = 0;
  private stopped = true;
  private stopReason = 'Not started';
  private auditSeq = 0;
  private lastScreenshot: string | null = null;
  constructor(
    private command = defaultDesktopWorker().command,
    private args = defaultDesktopWorker().args,
    private limits = defaultLimits(),
    private auditDir = process.env.ECHOFLOW_AUDIT_DIR,
    private harness = process.env.ECHOFLOW_HARNESS ?? 'mcp-stdio',
    private writeScreenshot: typeof writeFile = writeFile,
  ) {}

  stop(reason = 'Stopped by caller'): Promise<void> {
    this.generation++;
    this.stopped = true;
    this.stopReason = reason;
    clearTimeout(this.deadline);
    const pending = this.pending;
    this.pending = undefined;
    if (pending) { clearTimeout(pending.timer); pending.reject(new Error(reason)); }
    // Give the worker time to tear down overlay/notify and release held inputs before emergency SIGKILL.
    const child = this.child;
    this.child = undefined;
    if (!child) return Promise.resolve();
    return new Promise<void>(resolveStop => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        resolveStop();
      };
      const killTimer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
        done();
      }, 3500);
      killTimer.unref?.();
      child.once?.('exit', done);
      child.once?.('close', done);
      try {
        if (child.stdin?.writable) {
          child.stdin.write('{"action":"stop"}\n');
          child.stdin.end();
        }
      } catch {}
      if (process.platform === 'win32') {
        const winWorker = defaultDesktopWorker();
        if (this.command === winWorker.command && this.args.length === winWorker.args.length && this.args.every((arg, i) => arg === winWorker.args[i])) {
          try {
            const release = spawn(this.command, [...this.args, '-ReleaseOnly'], {
              detached: true,
              stdio: 'ignore',
              windowsHide: true,
            });
            release.on('error', () => {});
            release.unref();
          } catch {
            // Best-effort cleanup; ignore spawn failures.
          }
        }
      }
      if (child.exitCode !== null || child.killed) done();
    });
  }

  private async audit(
    action: Record<string, unknown>,
    before: string | null,
    after: string | null,
    started: number,
    ok: boolean,
    extra: Record<string, unknown>,
  ) {
    if (!this.auditDir) return;
    const dir = resolve(this.auditDir);
    await mkdir(dir, { recursive: true });
    const ended = Date.now();
    await appendFile(
      resolve(dir, 'desktop.jsonl'),
      JSON.stringify({
        timestamp: new Date(ended).toISOString(),
        startedAt: new Date(started).toISOString(),
        endedAt: new Date(ended).toISOString(),
        step: this.steps,
        platform: process.platform,
        harness: this.harness,
        action: action.action,
        params: action,
        before,
        after,
        durationMs: ended - started,
        ok,
        stopReason: this.stopped ? this.stopReason : null,
        ...extra,
      }) + '\n',
    );
  }

  private sendWorkerCommand(payload: Record<string, unknown>): Promise<Reply> {
    return new Promise<Reply>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => this.stop('Desktop request timed out'), this.limits.requestMs);
      this.pending = { resolve: resolvePromise, reject: rejectPromise, timer };
      this.child!.stdin.write(JSON.stringify(payload) + '\n');
    });
  }

  private async persistAuditScreenshot(actionName: string, imageBase64: string, format: unknown, ensureActive: () => void) {
    const buf = Buffer.from(imageBase64, 'base64');
    let after: string | null = this.lastScreenshot;
    if (this.auditDir) {
      const dir = resolve(this.auditDir);
      await mkdir(dir, { recursive: true });
      const ext = format === 'jpeg' ? 'jpg' : 'png';
      const file = `${String(++this.auditSeq).padStart(3, '0')}-${actionName}.${ext}`;
      await this.writeScreenshot(resolve(dir, file), buf);
      ensureActive();
      after = file;
      this.lastScreenshot = file;
    }
    return { after, imageBytes: buf.length };
  }

  private captureDefaults(action: { format?: 'png' | 'jpeg'; quality?: number }) {
    const envFmt = process.env.ECHOFLOW_CAPTURE_FORMAT;
    const format = action.format ?? (envFmt === 'jpeg' || envFmt === 'png' ? envFmt : undefined);
    const envQ = Number.parseInt(process.env.ECHOFLOW_CAPTURE_QUALITY ?? '', 10);
    const quality = action.quality ?? (Number.isInteger(envQ) && envQ >= 1 && envQ <= 100 ? envQ : undefined);
    return {
      ...(format ? { format } : {}),
      ...(quality !== undefined ? { quality } : {}),
    };
  }

  async execute(input: unknown): Promise<Reply> {
    const action = desktopSchema.parse(input);
    const started = Date.now();
    const before = this.lastScreenshot;
    let operation: symbol | undefined;
    let generation = this.generation;
    const ensureActive = () => {
      if (this.stopped || generation !== this.generation) throw new Error(this.stopReason || 'Desktop session interrupted');
    };
    try {
      if (action.action === 'stop' || action.action === 'close') {
        await this.stop('Stopped by caller');
        const reply: Reply = {
          ok: true,
          stopped: true,
          reason: this.stopReason,
          step: this.steps,
          durationMs: Date.now() - started,
        };
        if (this.auditDir) await this.audit(action, before, this.lastScreenshot, started, true, { result: reply });
        return reply;
      }
      if (this.operation) throw new Error('Desktop is busy; stop remains available');
      operation = Symbol('desktop action');
      this.operation = operation;
      if (action.action === 'open') {
        await this.stop('Reopening session');
        generation = this.generation;
        this.stopped = false;
        this.steps = 0;
        this.lastScreenshot = null;
        this.stopReason = '';
        const child = spawn(this.command, this.args, { stdio: ['pipe', 'pipe', 'pipe'] });
        this.child = child;
        let stderr = '';
        child.stderr.on('data', b => { stderr = (stderr + b).slice(-2000); });
        const lines = createInterface({ input: child.stdout });
        lines.on('line', line => {
          if (this.child !== child || !this.pending) return;
          const pending = this.pending;
          this.pending = undefined; clearTimeout(pending.timer);
          try {
            const reply = JSON.parse(line) as Reply;
            if (!reply.ok) {
              const message = reply.error ?? 'Desktop worker failed';
              this.stop(message);
              pending.reject(new Error(message));
            } else {
              pending.resolve(reply);
            }
          } catch (error) {
            const message = (error as Error).message;
            this.stop(message);
            pending.reject(error as Error);
          }
        });
        child.on('error', e => { if (this.child === child) this.stop(e.message); });
        child.stdin.on('error', e => { if (this.child === child) this.stop(e.message); });
        child.on('exit', code => { lines.close(); if (this.child === child) this.stop(`Desktop worker exited (${code}): ${stderr}`); });
        this.deadline = setTimeout(() => this.stop('Desktop session time limit reached; open a new session'), this.limits.sessionMs);
      }
      if (this.stopped || !this.child) throw new Error('Desktop is stopped; call open first');

      if (action.action === 'steps') {
        const steps = action.steps!;
        if (this.steps + steps.length > this.limits.steps) {
          this.stop('Desktop action limit reached');
          throw new Error('Desktop action limit reached');
        }
        const batchId = `batch-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        let attempted = 0;
        let completed = 0;
        let lastReply: Reply | undefined;
        let lastAfter: string | null = before;
        let lastImageBytes: number | undefined;
        for (let i = 0; i < steps.length; i++) {
          ensureActive();
          const sub = steps[i];
          const subStarted = Date.now();
          const subBefore = this.lastScreenshot;
          const isLast = i === steps.length - 1;
          const shouldCapture = isLast || Boolean(sub.expect);
          const capOpts = shouldCapture ? this.captureDefaults(action) : {};
          const payload: Record<string, unknown> = {
            ...sub,
            ...(sub.monitor === undefined && action.monitor !== undefined ? { monitor: action.monitor } : {}),
            ...capOpts,
            capture: shouldCapture,
            settleMs: shouldCapture ? (sub.pauseMs ?? 150) : (sub.pauseMs ?? 50),
          };
          ++this.steps;
          attempted++;
          const rawSubReply = await this.sendWorkerCommand(payload);
          ensureActive();
          const domainFailed = rawSubReply.status === 'expectation_failed';
          if (domainFailed && typeof rawSubReply.image !== 'string') {
            const fallbackFrame = await this.sendWorkerCommand({
              action: 'screenshot',
              ...(payload.monitor !== undefined ? { monitor: payload.monitor } : {}),
              ...this.captureDefaults(action),
              capture: true,
              settleMs: 0,
            });
            Object.assign(rawSubReply, fallbackFrame, { status: 'expectation_failed', error: rawSubReply.error });
          }
          let subAfter: string | null = null;
          let imageBytes: number | undefined;
          if (typeof rawSubReply.image === 'string') {
            const saved = await this.persistAuditScreenshot(sub.action, rawSubReply.image, rawSubReply.format, ensureActive);
            subAfter = saved.after;
            imageBytes = saved.imageBytes;
            lastAfter = subAfter;
            lastImageBytes = imageBytes;
          }
          const subDurationMs = Date.now() - subStarted;
          const subCaptured = Boolean(subAfter);
          if (!domainFailed) completed++;
          lastReply = {
            ...rawSubReply,
            step: this.steps,
            durationMs: subDurationMs,
            captured: subCaptured,
            ...(subAfter ? { screenshot: subAfter } : {}),
            ...(imageBytes !== undefined ? { imageBytes } : {}),
          };
          if (this.auditDir) {
            const { image: _image, ...result } = lastReply;
            await this.audit(sub, subBefore, subAfter, subStarted, !domainFailed, {
              captured: subCaptured,
              batchId,
              batchIndex: i,
              batchSize: steps.length,
              result,
            });
          }
          if (domainFailed) {
            return {
              ...lastReply,
              ok: true,
              status: 'expectation_failed',
              attempted,
              completed,
              abortedAt: i,
              durationMs: Date.now() - started,
              ...(lastAfter ? { screenshot: lastAfter } : {}),
              ...(lastImageBytes !== undefined ? { imageBytes: lastImageBytes } : {}),
            };
          }
        }
        return {
          ...(lastReply ?? { ok: true }),
          attempted,
          completed,
          durationMs: Date.now() - started,
          ...(lastAfter ? { screenshot: lastAfter } : {}),
          ...(lastImageBytes !== undefined ? { imageBytes: lastImageBytes } : {}),
        };
      }

      if (++this.steps > this.limits.steps) {
        this.stop('Desktop action limit reached');
        throw new Error('Desktop action limit reached');
      }
      const rawReply = await this.sendWorkerCommand({ ...action, ...this.captureDefaults(action) });
      ensureActive();
      const durationMs = Date.now() - started;
      let after = this.lastScreenshot;
      let imageBytes: number | undefined;
      if (typeof rawReply.image === 'string') {
        const saved = await this.persistAuditScreenshot(action.action, rawReply.image, rawReply.format, ensureActive);
        after = saved.after;
        imageBytes = saved.imageBytes;
      }
      const reply: Reply = {
        ...rawReply,
        step: this.steps,
        durationMs,
        captured: Boolean(typeof rawReply.image === 'string'),
        ...(after ? { screenshot: after } : {}),
        ...(imageBytes !== undefined ? { imageBytes } : {}),
      };
      if (this.auditDir) {
        const { image: _image, ...result } = reply;
        await this.audit(action, before, after, started, true, { captured: reply.captured, result });
      }
      ensureActive();
      return reply;
    } catch (error) {
      if (operation && generation === this.generation && !this.stopped) await this.stop((error as Error).message);
      if (this.auditDir) await this.audit(action, before, null, started, false, { captured: false, error: (error as Error).message });
      throw error;
    } finally {
      if (operation && this.operation === operation) this.operation = undefined;
    }
  }
}

export function registerDesktop(server: McpServer) {
  const session = new DesktopSession();
  server.registerTool('desktop', {
    description: 'Always call action="open" first before list_monitors, select_monitor, or any other action; open requests consent on Ubuntu and returns the authorized monitors list and initial screenshot. Control the REAL Ubuntu or Windows desktop (opt-in ECHOFLOW_DESKTOP=1). Ubuntu uses a consented portal session; Windows uses win32-user32. Both backends support list_monitors and select_monitor (zero-based session ID), optional monitor per action, toMonitor for drag destination, elements, marks: true on screenshot/elements, click_mark, crop/grid/settleOnStable/deltaBbox, continuous controls (move_relative, key_down, key_up, mouse_down, mouse_up), reactive watch_roi, and action="steps" (1..5 sequential actions on one monitor). Coordinates are pixels of that monitor screenshot (coordinateWidth x coordinateHeight), never global desktop coordinates. Each captured action returns a fresh screenshot with monitor metadata. Selecting/capturing a monitor does not focus its windows; click a field before typing. stop releases all held inputs and disconnects. Session limit 5 minutes (ECHOFLOW_SESSION_MS) / 100 calls.',
    inputSchema: desktopSchema,
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  }, async input => {
    try {
      const { image, ...report } = await session.execute(input);
      const mimeType = report.mimeType === 'image/jpeg' ? 'image/jpeg' : 'image/png';
      return { content: [{ type: 'text' as const, text: JSON.stringify(report) },
        ...(image ? [{ type: 'image' as const, mimeType, data: image }] : [])] };
    } catch (error) {
      return { isError: true, content: [{ type: 'text' as const, text: (error as Error).message }] };
    }
  });
  return () => session.stop('MCP disconnected');
}
