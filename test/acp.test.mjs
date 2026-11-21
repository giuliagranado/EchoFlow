import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgyAcpSessionHost, resolveAcpModelId } from '../scripts/acp-client.mjs';
import { compileIntent, replayTask, validateTask } from '../scripts/task.mjs';

test('resolveAcpModelId matches model + effort suffix or defaults by effort', () => {
  const models = [
    { modelId: 'gemini-4-neon-low' },
    { modelId: 'gemini-4-neon-medium' },
    { modelId: 'gemini-3.8-flash-low' },
  ];
  assert.equal(resolveAcpModelId(models, 'gemini-4-neon', 'low'), 'gemini-4-neon-low');
  assert.equal(resolveAcpModelId(models, 'gemini-3.8-flash-low', 'low'), 'gemini-3.8-flash-low');
  assert.equal(resolveAcpModelId(models, null, 'low'), 'gemini-4-neon-low');
});

test('AgyAcpSessionHost reuses one warm process across two isolated sessions', async () => {
  const mockAcp = `
    const rl = require('readline').createInterface({ input: process.stdin });
    let seq = 0;
    const closed = [];
    rl.on('line', line => {
      const req = JSON.parse(line);
      if (req.method === 'initialize') {
        console.log(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1 } }));
      } else if (req.method === 'session/new') {
        seq++;
        console.log(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { sessionId: 'sess-' + seq, models: { availableModels: [{ modelId: 'gemini-3.8-flash-low' }] } } }));
      } else if (req.method === 'session/set_model') {
        console.log(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: {} }));
      } else if (req.method === 'session/prompt') {
        console.log(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: req.params.sessionId, text: 'working' } }));
        console.log(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 } } }));
      } else if (req.method === 'session/close') {
        closed.push(req.params.sessionId);
        console.log(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { closed } }));
      }
    });
  `;
  const host = new AgyAcpSessionHost({ bin: process.execPath, args: ['-e', mockAcp] });
  try {
    const r1 = await host.runTask({
      cwd: '/tmp',
      mcpServers: [{ name: 'echoflow', command: 'node', args: ['-v'], env: { ECHOFLOW_BROWSER: '1' } }],
      model: 'gemini-3.8-flash-low',
      effort: 'low',
      prompt: 'Task 1',
    });
    const r2 = await host.runTask({
      cwd: '/tmp',
      mcpServers: [{ name: 'echoflow', command: 'node', args: ['-v'], env: { ECHOFLOW_DESKTOP: '1' } }],
      model: 'gemini-3.8-flash-low',
      effort: 'low',
      prompt: 'Task 2',
    });
    assert.equal(r1.sessionId, 'sess-1');
    assert.equal(r2.sessionId, 'sess-2');
    assert.equal(r1.stopReason, 'end_turn');
    assert.equal(r2.usage.total_tokens, 12);
    assert.match(r1.eventsOutput, /"type":"result"/);
  } finally {
    await host.close();
  }
});

test('compileIntent caches conditional tasks (0 model calls on repeat) and replayTask handles branches + stopIfMatched', async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), 'echoflow-intent-'));
  try {
    const steps = [
      {
        args: { action: 'open' },
        expect: { value: '', success: 'false' },
        branches: [
          {
            when: { result: 'AMBIGUOUS_DIALOG' },
            stopIfMatched: true,
            reason: 'Guarded dialog requires user confirmation',
          },
          {
            when: { success: 'false' },
            thenSteps: [
              { args: { action: 'fill', selector: '#message', text: 'EchoFlow OK' }, expect: { value: 'EchoFlow OK' } },
              { args: { action: 'click', selector: 'button[type=submit]' }, expect: { success: 'true' } },
            ],
          },
        ],
      },
    ];
    const first = await compileIntent({
      goal: 'Confirm EchoFlow OK',
      tool: 'browser',
      cacheDir,
      steps,
      done: { criterion: 'Confirmed', check: { type: 'browser_state', expect: { success: 'true' } } },
    });
    assert.equal(first.cached, false);
    assert.equal(first.modelCalls, 1);
    validateTask(first.task);

    const second = await compileIntent({ goal: 'Confirm EchoFlow OK', tool: 'browser', cacheDir });
    assert.equal(second.cached, true);
    assert.equal(second.modelCalls, 0);

    // Fake MCP client exercising normal branch execution.
    const makeFakeClient = stateByCall => {
      let idx = 0;
      return {
        async connect() {},
        async close() {},
        async callTool({ arguments: args }) {
          if (args.action === 'close') return { content: [{ type: 'text', text: 'closed' }] };
          const st = stateByCall[idx++];
          return { structuredContent: st, content: [{ type: 'text', text: JSON.stringify(st) }] };
        },
      };
    };

    const runOk = await replayTask(second.task, {
      client: makeFakeClient([
        { url: 'http://127.0.0.1:4317/', value: '', result: 'Aguardando confirmação', success: 'false' },
        { url: 'http://127.0.0.1:4317/', value: 'EchoFlow OK', result: 'Aguardando confirmação', success: 'false' },
        { url: 'http://127.0.0.1:4317/', value: 'EchoFlow OK', result: 'SUCESSO: EchoFlow OK', success: 'true' },
      ]),
    });
    assert.equal(runOk.ok, true);
    assert.equal(runOk.stepsExecuted, 3);

    // Guarded branch stops BEFORE any further clicks.
    const runStop = await replayTask(second.task, {
      client: makeFakeClient([
        { url: 'http://127.0.0.1:4317/', value: '', result: 'AMBIGUOUS_DIALOG', success: 'false' },
      ]),
    });
    assert.equal(runStop.ok, false);
    assert.equal(runStop.stoppedByBranch, true);
    assert.equal(runStop.stepsExecuted, 0);
  } finally {
    await rm(cacheDir, { recursive: true, force: true });
  }
});
