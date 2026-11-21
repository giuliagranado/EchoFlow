import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export function supportsAgyAcp(bin) {
  if (process.env.ECHOFLOW_AGY_ACP === '0') return false;
  if (process.env.ECHOFLOW_FORCE_ACP === '1') return true;
  if (typeof bin !== 'string' || !bin.trim()) return false;
  return !/\.(mjs|cjs|js)$/i.test(bin);
}

export function resolveAcpModelId(availableModels = [], model = null, effort = 'low') {
  const ids = availableModels.map(m => m?.modelId).filter(Boolean);
  if (!ids.length) return model ?? null;
  if (model) {
    if (ids.includes(model)) return model;
    if (effort && ids.includes(`${model}-${effort}`)) return `${model}-${effort}`;
    const fuzzy = ids.find(id => id.toLowerCase().includes(String(model).toLowerCase()));
    if (fuzzy) return fuzzy;
  }
  if (effort) {
    const withEffort = ids.find(id => id.endsWith(`-${effort}`));
    if (withEffort) return withEffort;
  }
  return null;
}

export class AgyAcpSessionHost {
  constructor({ bin, args = ['acp', '--dangerously-skip-permissions'], env = process.env } = {}) {
    this.bin = bin;
    this.args = args;
    this.env = env;
    this.child = null;
    this.nextId = 1;
    this.pending = new Map();
    this.notificationHandler = null;
    this.initialized = false;
  }

  async start() {
    if (this.child && this.initialized) return;
    this.child = spawn(this.bin, this.args, {
      env: this.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stderr = '';
    this.child.stderr.on('data', d => { stderr = (stderr + d).slice(-8000); });
    const rl = createInterface({ input: this.child.stdout });
    rl.on('line', line => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const { resolve, reject, timer } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(timer);
        if (msg.error) reject(new Error(msg.error.message ?? JSON.stringify(msg.error)));
        else resolve(msg.result ?? {});
      } else if (msg.method && this.notificationHandler) {
        this.notificationHandler(msg);
      }
    });
    this.child.once('exit', code => {
      rl.close();
      for (const { reject, timer } of this.pending.values()) {
        clearTimeout(timer);
        reject(new Error(`ACP server exited (${code}): ${stderr.trim()}`));
      }
      this.pending.clear();
      this.child = null;
      this.initialized = false;
    });
    await this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'echoflow', version: '0.1.0' },
    }, 30000);
    this.initialized = true;
  }

  request(method, params, timeoutMs = 60000) {
    if (!this.child?.stdin?.writable) throw new Error('ACP host is not running');
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`ACP request ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  async runTask({ cwd, mcpServers = [], model = null, effort = 'low', prompt, timeoutMs = 300000 }) {
    await this.start();
    const formattedServers = mcpServers.map(srv => ({
      name: srv.name,
      command: srv.command,
      args: srv.args ?? [],
      env: Object.entries(srv.env ?? {}).map(([name, value]) => ({ name, value: String(value) })),
    }));
    const setupStart = Date.now();
    const newRes = await this.request('session/new', { cwd, mcpServers: formattedServers }, 30000);
    const mcpSetupMs = Date.now() - setupStart;
    const sessionId = newRes.sessionId;
    if (!sessionId) throw new Error('ACP session/new returned no sessionId');

    const resolvedModelId = resolveAcpModelId(newRes.models?.availableModels, model, effort);
    if (resolvedModelId) {
      await this.request('session/set_model', { sessionId, modelId: resolvedModelId }, 10000).catch(() => {});
    }

    const updates = [];
    this.notificationHandler = msg => updates.push(msg);
    try {
      const promptRes = await this.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: prompt }],
      }, timeoutMs);
      const usage = promptRes.usage ? {
        input_tokens: promptRes.usage.inputTokens ?? 0,
        output_tokens: promptRes.usage.outputTokens ?? 0,
        thinking_tokens: promptRes.usage.thoughtTokens ?? 0,
        cache_read_tokens: promptRes.usage.cachedReadTokens ?? 0,
        total_tokens: promptRes.usage.totalTokens ?? 0,
      } : null;
      const syntheticEvents = [...updates, { type: 'result', stopReason: promptRes.stopReason, usage }];
      return {
        sessionId,
        modelId: resolvedModelId,
        mcpSetupMs,
        stopReason: promptRes.stopReason ?? 'end_turn',
        usage,
        eventsOutput: syntheticEvents.map(e => JSON.stringify(e)).join('\n') + '\n',
      };
    } finally {
      this.notificationHandler = null;
      if (this.child) {
        await this.request('session/close', { sessionId }, 5000).catch(() => {});
      }
    }
  }

  async close() {
    if (!this.child) return;
    const proc = this.child;
    this.child = null;
    this.initialized = false;
    try { proc.stdin.end(); } catch {}
    try { proc.kill('SIGTERM'); } catch {}
  }
}
