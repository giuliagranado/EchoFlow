import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

const NAMED_KEYS = ['enter','tab','escape','backspace','delete','left','up','right','down','home','end','control','shift','alt','space'];
const keyName = z.string().refine(k => /^[a-zA-Z0-9 ]$/.test(k) || NAMED_KEYS.includes(k.toLowerCase()), 'Unsupported key');
export const desktopSchema = z.object({
  action: z.enum(['open','screenshot','move','move_relative','click','double_click','right_click','mouse_down','mouse_up','type','key','key_down','key_up','scroll','drag','wait','close','stop','list_monitors','select_monitor','elements','click_mark']),
  monitor: z.number().int().nonnegative().optional(),
  toMonitor: z.number().int().nonnegative().optional(),
  x: z.number().finite().nonnegative().optional(), y: z.number().finite().nonnegative().optional(),
  toX: z.number().finite().nonnegative().optional(), toY: z.number().finite().nonnegative().optional(),
  button: z.enum(['left','middle','right']).optional(),
  text: z.string().max(1000).optional(), keys: z.array(keyName).min(1).max(4).optional(),
  dx: z.number().finite().min(-2000).max(2000).optional(), dy: z.number().finite().min(-2000).max(2000).optional(),
  ms: z.number().int().min(0).max(5000).optional(),
  format: z.enum(['png','jpeg']).optional(),
  quality: z.number().int().min(1).max(100).optional(),
  scale: z.number().finite().gt(0).max(1).optional(),
  settleMs: z.number().int().min(0).max(5000).optional(),
  window: z.string().max(200).refine(s => s.trim().length > 0, 'window must not be empty').optional(),
  marks: z.boolean().optional(),
  mark: z.number().int().positive().optional(),
}).superRefine((a, ctx) => {
  const required: string[] = ['move','click','double_click','right_click','drag'].includes(a.action) ? ['x','y'] : [];
  if (a.action === 'drag') required.push('toX','toY');
  if (a.action === 'move_relative') required.push('dx','dy');
  if (a.action === 'select_monitor') required.push('monitor');
  if (a.action === 'click_mark') required.push('mark');
  if (a.toMonitor !== undefined && a.action !== 'drag') ctx.addIssue({ code: 'custom', path: ['toMonitor'], message: 'toMonitor is only valid for drag' });
  if (a.button !== undefined && a.action !== 'mouse_down' && a.action !== 'mouse_up') ctx.addIssue({ code: 'custom', path: ['button'], message: 'button is only valid for mouse_down and mouse_up' });
  if (a.mark !== undefined && a.action !== 'click_mark') ctx.addIssue({ code: 'custom', path: ['mark'], message: 'mark is only valid for click_mark' });
  if (a.window !== undefined && a.action !== 'elements') ctx.addIssue({ code: 'custom', path: ['window'], message: 'window is only valid for elements' });
  if (a.marks !== undefined && a.action !== 'screenshot' && a.action !== 'elements') ctx.addIssue({ code: 'custom', path: ['marks'], message: 'marks is only valid for screenshot and elements' });
  if (a.action === 'type') required.push('text');
  if (a.action === 'key' || a.action === 'key_down' || a.action === 'key_up') required.push('keys');
  if ((a.action === 'key_down' || a.action === 'key_up') && a.keys && a.keys.length !== 1) ctx.addIssue({ code: 'custom', path: ['keys'], message: `${a.action} requires keys with exactly 1 key` });
  if (a.action === 'scroll' && a.dx === undefined && a.dy === undefined) required.push('dy');
  for (const field of required) if (a[field as keyof typeof a] === undefined) ctx.addIssue({ code: 'custom', path: [field], message: `${a.action} requires ${field}` });
});
type Reply = { ok: boolean; image?: string; error?: string; [key: string]: unknown };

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
  private heldKeys = new Set<string>();
  private heldButtons = new Set<string>();
  private closingPromise: Promise<void> | null = null;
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
    const child = this.child;
    this.child = undefined;
    const heldKeys = [...this.heldKeys];
    const heldButtons = [...this.heldButtons];
    this.heldKeys.clear();
    this.heldButtons.clear();
    if (!child) {
      return this.closingPromise ?? Promise.resolve();
    }
    const prevClosing = this.closingPromise ?? Promise.resolve();
    const shutdown = (async () => {
      await prevClosing;
      let gracefulConfirmed = false;
      const exitPromise = new Promise<number | null>(resolveExit => {
        if (child.exitCode !== null || child.signalCode !== null) {
          resolveExit(child.exitCode);
          return;
        }
        child.once('exit', code => resolveExit(code));
      });
      try {
        if (child.stdin?.writable) {
          child.stdin.write('{"action":"stop"}\n');
          child.stdin.end();
        }
      } catch {}
      const exitCode = await Promise.race([
        exitPromise,
        new Promise<'timeout'>(r => {
          const t = setTimeout(() => r('timeout'), 250);
          t.unref?.();
        }),
      ]);
      if (exitCode === 0) {
        gracefulConfirmed = true;
      } else {
        try { child.kill('SIGKILL'); } catch {}
        await Promise.race([
          exitPromise,
          new Promise<void>(r => {
            const t = setTimeout(r, 200);
            t.unref?.();
          }),
        ]);
      }
      if (!gracefulConfirmed && process.platform === 'win32') {
        const winWorker = defaultDesktopWorker();
        if (this.command === winWorker.command && this.args.length === winWorker.args.length && this.args.every((arg, i) => arg === winWorker.args[i])) {
          await new Promise<void>(resolveFallback => {
            try {
              const release = spawn(this.command, [...this.args, '-ReleaseOnly'], {
                stdio: 'ignore',
                windowsHide: true,
                env: {
                  ...process.env,
                  ...(heldKeys.length ? { ECHOFLOW_HELD_KEYS: JSON.stringify(heldKeys) } : {}),
                  ...(heldButtons.length ? { ECHOFLOW_HELD_BUTTONS: JSON.stringify(heldButtons) } : {}),
                },
              });
              const fbTimer = setTimeout(() => {
                try { release.kill('SIGKILL'); } catch {}
                resolveFallback();
              }, 2000);
              fbTimer.unref?.();
              release.once('exit', () => { clearTimeout(fbTimer); resolveFallback(); });
              release.once('error', () => { clearTimeout(fbTimer); resolveFallback(); });
            } catch {
              resolveFallback();
            }
          });
        }
      }
    })();
    this.closingPromise = shutdown.finally(() => {
      if (this.closingPromise === tracked) this.closingPromise = null;
    });
    const tracked = this.closingPromise;
    return tracked;
  }

  private async audit(
    action: z.infer<typeof desktopSchema>,
    before: string | null,
    after: string | null,
    started: number,
    ok: boolean,
    extra: Record<string, unknown>,
  ) {
    if (!this.auditDir) return;
    const dir = resolve(this.auditDir);
    await mkdir(dir, { recursive: true });
    await appendFile(
      resolve(dir, 'desktop.jsonl'),
      JSON.stringify({
        timestamp: new Date().toISOString(),
        step: this.steps,
        platform: process.platform,
        harness: this.harness,
        action: action.action,
        params: action,
        before,
        after,
        durationMs: Date.now() - started,
        ok,
        stopReason: this.stopped ? this.stopReason : null,
        ...extra,
      }) + '\n',
    );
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
        const stopPromise = this.stop('Reopening session');
        generation = this.generation;
        await stopPromise;
        if (generation !== this.generation) {
          throw new Error(this.stopReason || 'Desktop session interrupted');
        }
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
      if (++this.steps > this.limits.steps) {
        this.stop('Desktop action limit reached');
        throw new Error('Desktop action limit reached');
      }
      if (action.action === 'key_down' && action.keys?.[0]) this.heldKeys.add(action.keys[0].toLowerCase());
      if (action.action === 'mouse_down') this.heldButtons.add(action.button ?? 'left');
      const rawReply = await new Promise<Reply>((resolvePromise, rejectPromise) => {
        const timer = setTimeout(() => this.stop('Desktop request timed out'), this.limits.requestMs);
        this.pending = { resolve: resolvePromise, reject: rejectPromise, timer };
        this.child!.stdin.write(JSON.stringify(action) + '\n');
      });
      ensureActive();
      if (action.action === 'key_up' && action.keys?.[0]) this.heldKeys.delete(action.keys[0].toLowerCase());
      if (action.action === 'mouse_up') this.heldButtons.delete(action.button ?? 'left');
      const durationMs = Date.now() - started;
      let after = this.lastScreenshot;
      if (this.auditDir && typeof rawReply.image === 'string') {
        const dir = resolve(this.auditDir);
        await mkdir(dir, { recursive: true });
        const ext = rawReply.format === 'jpeg' ? 'jpg' : 'png';
        const file = `${String(++this.auditSeq).padStart(3, '0')}-${action.action}.${ext}`;
        await this.writeScreenshot(resolve(dir, file), Buffer.from(rawReply.image, 'base64'));
        ensureActive();
        after = file;
        this.lastScreenshot = file;
      }
      const reply: Reply = { ...rawReply, step: this.steps, durationMs, ...(after ? { screenshot: after } : {}) };
      if (this.auditDir) {
        const { image: _image, ...result } = reply;
        await this.audit(action, before, after, started, true, { result });
      }
      ensureActive();
      return reply;
    } catch (error) {
      if (operation && generation === this.generation && !this.stopped) this.stop((error as Error).message);
      if (this.auditDir) await this.audit(action, before, this.lastScreenshot, started, false, { error: (error as Error).message });
      throw error;
    } finally {
      if (operation && this.operation === operation) this.operation = undefined;
    }
  }
}

export function registerDesktop(server: McpServer) {
  const session = new DesktopSession();
  server.registerTool('desktop', {
    description: 'Always call action="open" first before list_monitors, select_monitor, or any other action; open requests consent on Ubuntu and returns the authorized monitors list and initial screenshot. Control the REAL Ubuntu or Windows desktop (opt-in ECHOFLOW_DESKTOP=1). Ubuntu uses a consented portal session; Windows uses win32-user32. Both backends support list_monitors and select_monitor (zero-based session ID), optional monitor per action, and toMonitor for drag destination. Coordinates are pixels of that monitor screenshot, never global desktop coordinates. Windows also supports elements (UI Automation elements of the foreground window or matching window title, max 200), marks: true on screenshot/elements (numbered boxes), and click_mark (clicks the center of mark from the last elements call). Each action returns a fresh screenshot with monitor metadata. Selecting/capturing a monitor does not focus its windows; click a field before typing. stop releases held inputs and disconnects. Session limit 5 minutes (ECHOFLOW_SESSION_MS) / 100 calls.',
    inputSchema: desktopSchema,
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  }, async input => {
    try {
      const { image, ...report } = await session.execute(input);
      const mimeType = report.format === 'jpeg' ? 'image/jpeg' : 'image/png';
      return { content: [{ type: 'text' as const, text: JSON.stringify(report) },
        ...(image ? [{ type: 'image' as const, mimeType, data: image }] : [])] };
    } catch (error) {
      return { isError: true, content: [{ type: 'text' as const, text: (error as Error).message }] };
    }
  });
  return () => session.stop('MCP disconnected');
}
