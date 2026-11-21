import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { parseFastArgs, runFast } from '../scripts/fast-run.mjs';

async function mockModels(t, motor, replies) {
  const requests = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push({ path: request.url, headers: request.headers, body: JSON.parse(Buffer.concat(chunks)) });
    const reply = replies[requests.length - 1];
    if (!reply) {
      response.writeHead(500).end();
      return;
    }
    if (typeof reply === 'function') return reply();
    const output = JSON.stringify(reply);
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify(motor === 'local'
      ? { response: output }
      : { choices: [{ message: { content: output } }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    requests,
    env: {
      ECHOFLOW_OLLAMA_URL: `${url}/api/generate`,
      ECHOFLOW_CLOUD_BASE_URL: `${url}/v1`,
      ECHOFLOW_CLOUD_MODEL: 'mock-vision',
      ECHOFLOW_PLANNER_MODEL: 'mock-planner',
      OPENAI_API_KEY: 'mock-key',
    },
  };
}

function mockDesktop({ frozen = false } = {}) {
  const actions = [];
  return {
    actions,
    stop: () => actions.push({ action: 'aborted' }),
    async execute(input) {
      actions.push(input);
      return {
        ok: true, image: Buffer.from(String(frozen ? 1 : actions.length)).toString('base64'),
        mimeType: 'image/jpeg', width: 130, height: 65, coordinateWidth: 200, coordinateHeight: 100,
      };
    },
  };
}

for (const motor of ['local', 'cloud']) {
  test(`--motor ${motor} uses direct HTTP for the planner and successive visual decisions`, async t => {
    const { requests, env } = await mockModels(t, motor, [
      { goals: ['Selecione o jogo', 'Ande para frente'] },
      { action: 'click', x: 500, y: 1000 },
      { action: 'next' },
      { action: 'key_down', keys: ['w'] },
      { action: 'move_relative', dx: 12, dy: -3 },
      { action: 'key_up', keys: ['w'] },
      { action: 'next' },
    ]);
    const desktop = mockDesktop();
    const options = parseFastArgs(['--motor', motor, 'Colete madeira'], { ECHOFLOW_FAST_MOTOR: 'invalid' });
    assert.deepEqual(await runFast({ ...options, env, desktop }), { status: 'completed', steps: 6, replans: 0 });
    const capture = { format: 'jpeg', quality: 65, scale: 0.65, settleMs: 0 };
    assert.deepEqual(desktop.actions, [
      { action: 'open', ...capture },
      { action: 'click', x: 100, y: 99, ...capture },
      { action: 'screenshot', ...capture },
      { action: 'key_down', keys: ['w'], ...capture },
      { action: 'move_relative', dx: 12, dy: -3, ...capture },
      { action: 'key_up', keys: ['w'], ...capture },
      { action: 'stop' },
    ]);
    const [planner, click, , movement] = requests;
    assert.equal(planner.body.model, 'mock-planner');
    if (motor === 'local') {
      assert.equal(planner.path, '/api/generate');
      assert.match(planner.body.prompt, /Colete madeira/);
      assert.equal(planner.body.images, undefined);
      assert.equal(click.body.model, 'lfm3-vl');
      assert.deepEqual(click.body.images, ['MQ==']);
      assert.equal(click.body.think, false);
      assert.match(click.body.prompt, /Selecione o jogo/);
      assert.match(movement.body.prompt, /Ande para frente/);
    } else {
      assert.equal(planner.path, '/v1/chat/completions');
      assert.equal(click.headers.authorization, 'Bearer mock-key');
      assert.equal(click.body.model, 'mock-vision');
      assert.equal(click.body.messages[0].content[1].image_url.url, 'data:image/jpeg;base64,MQ==');
      assert.match(movement.body.messages[0].content[0].text, /Ande para frente/);
    }
  });
}

test('unchanged frames trigger replanning after releasing held inputs', async t => {
  const { env, requests } = await mockModels(t, 'local', [
    { goals: ['Avance'] },
    { action: 'mouse_down', button: 'left' },
    ...Array.from({ length: 4 }, () => ({ action: 'screenshot' })),
    { goals: ['Verifique se avançou'] },
    { action: 'next' },
  ]);
  const desktop = mockDesktop({ frozen: true });
  assert.deepEqual(await runFast({ goal: 'Avance', env, desktop }), { status: 'completed', steps: 6, replans: 1 });
  assert.equal(requests[6].body.model, 'mock-planner');
  assert.deepEqual(requests[6].body.images, ['MQ==']);
  assert.deepEqual(desktop.actions.slice(-2).map(({ action, button }) => ({ action, button })),
    [{ action: 'mouse_up', button: 'left' }, { action: 'stop', button: undefined }]);
});

test('malformed model actions stop the session after held input', async t => {
  const { env } = await mockModels(t, 'local', [
    { goals: ['Avance'] },
    { action: 'key_down', keys: ['w'] },
    { action: 'open' },
  ]);
  const desktop = mockDesktop();
  await assert.rejects(runFast({ goal: 'Avance', env, desktop }), /outside the expected schema/);
  assert.deepEqual(desktop.actions.map(({ action }) => action), ['open', 'key_down', 'stop']);
});

test('environment selects motor when no flag is given', () => {
  assert.equal(parseFastArgs(['Avance'], { ECHOFLOW_FAST_MOTOR: 'cloud' }).motor, 'cloud');
});

test('abort during inference releases held input before the runner settles', async t => {
  const controller = new AbortController();
  const { env } = await mockModels(t, 'local', [
    { goals: ['Avance'] },
    { action: 'key_down', keys: ['w'] },
    () => controller.abort(new Error('Test interrupt')),
  ]);
  const desktop = mockDesktop();
  const runAction = desktop.execute.bind(desktop);
  const heldKeys = new Set();
  desktop.execute = async action => {
    if (action.action === 'key_down') heldKeys.add(action.keys[0]);
    if (action.action === 'stop') {
      await new Promise(resolve => setImmediate(resolve));
      heldKeys.clear();
    }
    return runAction(action);
  };
  await assert.rejects(runFast({ goal: 'Avance', env, desktop, signal: controller.signal }), /Test interrupt/);
  assert.equal(heldKeys.size, 0);
  assert.deepEqual(desktop.actions.map(({ action }) => action), ['open', 'key_down', 'aborted', 'stop']);
});
