import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { killProcessTree, resolveBinInvocation } from './harness-run.mjs';

/** Warm agy ACP (Agent Client Protocol) host: one `agy acp` process, one isolated session per task. */

export function supportsAgyAcp(bin, env = process.env) {
  if (env.ECHOFLOW_AGY_ACP === '0') return false;
  if (env.ECHOFLOW_FORCE_ACP === '1') return true;
  if (typeof bin !== 'string' || !bin.trim()) return false;
  // Test doubles (.mjs/.js fakes of the agy CLI) speak stream-json, not ACP.
  return !/\.(mjs|cjs|js)$/i.test(bin);
}

export function resolveAcpModelId(availableModels = [], model = null, effort = 'low') {
  const ids = (availableModels ?? []).map(m => m?.modelId).filter(Boolean);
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

// agy ACP names MCP tools `mcp_<server>_<tool>` (probed 2026-11-23 with agy acp); title is "Run <name>".
const MCP_NAME = /^mcp_([a-z0-9-]+?)_(.+)$/i;

/**
 * Maps ACP session/update tool calls to the agy stream-json `step_update` shape so the existing
 * graders (normalizeEvents agy) and timing summaries work unchanged.
 */
export function acpUpdatesToAgyEvents(updates, { stopReason, usage } = {}) {
  const events = [];
  const index = new Map();
  const chunks = [];
  for (const msg of updates) {
    const u = msg?.params?.update;
    if (!u) continue;
    if (u.sessionUpdate === 'agent_message_chunk') {
      const text = typeof u.content?.text === 'string' ? u.content.text : (typeof u.text === 'string' ? u.text : '');
      if (text) chunks.push(text);
      continue;
    }
    if (u.sessionUpdate !== 'tool_call' && u.sessionUpdate !== 'tool_call_update') continue;
    let step = index.get(u.toolCallId);
    if (!step) {
      step = { step_index: index.size, tool_name: null, state: 'ACTIVE', tool_info: { parameters: {} } };
      index.set(u.toolCallId, step);
    }
    const name = String(u.name ?? '').trim() || String(u.title ?? '').replace(/^Run\s+/, '').trim();
    const { toolSummary: _summary, ...args } = (u.rawInput && typeof u.rawInput === 'object') ? u.rawInput : (u.args ?? {});
    if (name) {
      const mcp = MCP_NAME.exec(name);
      step.tool_name = mcp ? 'call_mcp_tool' : name;
      step.tool_info.parameters = mcp ? { ServerName: mcp[1], ToolName: mcp[2], Arguments: args } : args;
    }
    if (u.status === 'completed') step.state = 'DONE';
    else if (u.status === 'failed') { step.state = 'DONE'; step.error = 'failed'; }
    events.push({ event: 'step_update', step_update: structuredClone(step) });
  }
  const status = stopReason === 'end_turn' ? 'SUCCESS' : String(stopReason ?? 'UNKNOWN').toUpperCase();
  const finalText = chunks.join('').trim();
  events.push({ type: 'result', event: 'result', stopReason, result: { status, ...(finalText ? { text: finalText } : {}) }, usage });
  return events;
}

const EFFORT_SUFFIX = /-(low|medium|high|xhigh|max)$/i;

export class AgyAcpSessionHost {
  constructor({ bin, args = ['acp', '--dangerously-skip-permissions'], env = process.env, cwd } = {}) {
    if (typeof bin !== 'string' || !bin.trim()) throw new Error('AgyAcpSessionHost requires bin');
    this.bin = bin;
    this.args = args;
    this.env = env;
    this.cwd = cwd;
    this.child = null;
    this.nextId = 1;
    this.pending = new Map();
    this.sessions = new Map(); // sessionId -> updates[]
    this.starting = null;
    this.stderr = '';
    this.initializeCount = 0;
    this.exited = null;
  }

  get running() {
    return Boolean(this.child && this.child.exitCode === null && !this.child.killed);
  }

  start() {
    if (this.running && !this.starting) return Promise.resolve();
    this.starting ??= this.#spawn().finally(() => { this.starting = null; });
    return this.starting;
  }

  async #spawn() {
    const inv = resolveBinInvocation(this.bin, this.args);
    const child = spawn(inv.command, inv.args, {
      env: this.env,
      cwd: this.cwd,
      shell: inv.shell,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    this.exited = new Promise(res => child.once('close', res));
    child.stderr.on('data', d => { this.stderr = (this.stderr + d).slice(-16000); });
    child.stdin.on('error', () => {}); // EPIPE after the agent died is reported through 'exit'
    const rl = createInterface({ input: child.stdout });
    rl.on('line', line => this.#onLine(line));
    const failAll = reason => {
      for (const { reject, timer } of this.pending.values()) { clearTimeout(timer); reject(reason); }
      this.pending.clear();
    };
    child.once('error', err => failAll(new Error(`ACP host failed to start: ${err.message}`)));
    child.once('exit', code => {
      rl.close();
      failAll(new Error(`ACP server exited (${code}): ${this.stderr.trim().slice(-2000)}`));
      if (this.child === child) this.child = null;
    });
    await this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'echoflow', version: '0.1.0' },
    }, 30000);
    this.initializeCount++;
  }

  #write(obj) {
    if (!this.child?.stdin?.writable) throw new Error('ACP host is not running');
    this.child.stdin.write(JSON.stringify(obj) + '\n');
  }

  #onLine(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.id !== undefined && msg.method === undefined) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) entry.reject(new Error(msg.error.message ?? JSON.stringify(msg.error)));
      else entry.resolve(msg.result ?? {});
      return;
    }
    if (msg.method && msg.id !== undefined) {
      // Agent -> client request: answer so the agent never blocks on us.
      if (msg.method === 'session/request_permission') {
        const options = msg.params?.options ?? [];
        const allow = options.find(o => /allow/i.test(o?.kind ?? '')) ?? options[0];
        this.#safeWrite(allow
          ? { jsonrpc: '2.0', id: msg.id, result: { outcome: { outcome: 'selected', optionId: allow.optionId } } }
          : { jsonrpc: '2.0', id: msg.id, result: { outcome: { outcome: 'cancelled' } } });
      } else {
        this.#safeWrite({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not supported by EchoFlow client: ${msg.method}` } });
      }
      return;
    }
    if (msg.method === 'session/update') {
      this.sessions.get(msg.params?.sessionId)?.push(msg);
    }
  }

  #safeWrite(obj) {
    try { this.#write(obj); } catch {}
  }

  request(method, params, timeoutMs = 60000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = Number.isFinite(timeoutMs) && timeoutMs > 0
        ? setTimeout(() => {
            this.pending.delete(id);
            reject(new Error(`ACP request ${method} timed out after ${timeoutMs}ms`));
          }, timeoutMs)
        : null;
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.#write({ jsonrpc: '2.0', id, method, params });
      } catch (error) {
        if (timer) clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  /** Cancels every in-flight prompt (ACP session/cancel notification); the prompt then resolves with stopReason cancelled. */
  cancelAll() {
    for (const sessionId of this.sessions.keys()) this.#safeWrite({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } });
  }

  async runTask({ cwd, mcpServers = [], model = null, effort = 'low', prompt, images = [], timeoutMs = 300000 }) {
    await this.start();
    const formattedServers = mcpServers.map(srv => ({
      name: srv.name,
      command: srv.command,
      args: srv.args ?? [],
      env: Object.entries(srv.env ?? {}).map(([name, value]) => ({ name, value: String(value) })),
    }));
    const setupStart = Date.now();
    const newRes = await this.request('session/new', { cwd, mcpServers: formattedServers }, 60000);
    const mcpSetupMs = Date.now() - setupStart;
    const sessionId = newRes.sessionId;
    if (!sessionId) throw new Error('ACP session/new returned no sessionId');
    const updates = [];
    this.sessions.set(sessionId, updates);
    try {
      // No explicit model: keep the user's current agy model and only swap its effort suffix.
      const current = newRes.models?.currentModelId ?? null;
      const wanted = model ?? (current ? current.replace(EFFORT_SUFFIX, '') : null);
      const resolvedModelId = resolveAcpModelId(newRes.models?.availableModels, wanted, effort);
      if (resolvedModelId && resolvedModelId !== newRes.models?.currentModelId) {
        await this.request('session/set_model', { sessionId, modelId: resolvedModelId }, 10000).catch(() => {});
      }
      const promptBlocks = [{ type: 'text', text: prompt }];
      if (Array.isArray(images)) {
        for (const img of images) {
          if (!img?.data) continue;
          promptBlocks.push({
            type: 'image',
            data: img.data,
            mimeType: img.mimeType || 'image/jpeg',
          });
        }
      }
      const promptRes = await this.request('session/prompt', {
        sessionId,
        prompt: promptBlocks,
      }, timeoutMs).catch(error => {
        this.#safeWrite({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } });
        throw error;
      });
      const u = promptRes.usage ?? promptRes._meta?.usage;
      const usage = u ? {
        input_tokens: u.inputTokens ?? u.input_tokens ?? 0,
        output_tokens: u.outputTokens ?? u.output_tokens ?? 0,
        thinking_tokens: u.thoughtTokens ?? u.thinking_tokens ?? 0,
        cache_read_tokens: u.cachedReadTokens ?? u.cache_read_tokens ?? 0,
        total_tokens: u.totalTokens ?? u.total_tokens ?? 0,
      } : null;
      const stopReason = promptRes.stopReason ?? 'end_turn';
      const events = acpUpdatesToAgyEvents(updates, { stopReason, usage });
      return {
        sessionId,
        modelId: resolvedModelId ?? current ?? model ?? null,
        mcpSetupMs,
        stopReason,
        usage,
        updates,
        events,
        eventsOutput: events.map(e => JSON.stringify(e)).join('\n') + '\n',
        finalText: events.at(-1)?.result?.text ?? null,
      };
    } finally {
      this.sessions.delete(sessionId);
      if (this.running) await this.request('session/close', { sessionId }, 3000).catch(() => {});
    }
  }

  async close() {
    const child = this.child;
    this.child = null;
    this.sessions.clear();
    if (!child) return;
    try { child.stdin.end(); } catch {}
    const exited = this.exited ?? Promise.resolve();
    const graceful = await Promise.race([exited.then(() => true), new Promise(r => setTimeout(() => r(false), 1500))]);
    // agy may spawn MCP children (echoflow servers); kill the whole tree.
    if (!graceful && child.exitCode === null) killProcessTree(child.pid);
    await Promise.race([exited, new Promise(r => setTimeout(r, 3000))]);
  }
}
