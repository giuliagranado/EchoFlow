import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createAcceptanceServer } from '../scripts/acceptance-server.mjs';
import { acceptanceFlow } from '../scripts/acceptance-flow.mjs';

test('browser MCP completes fixture, verifies download and reset, rejects invalid sequence', { timeout: 60000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-'));
  const fixture = createAcceptanceServer(); fixture.listen(0, '127.0.0.1'); await once(fixture, 'listening');
  const client = new Client({ name: 'browser-test', version: '0.1.0' });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath,
      args: [fileURLToPath(new URL('../dist/index.js', import.meta.url))],
      env: { ...process.env, ECHOFLOW_BROWSER: '1', ECHOFLOW_FIXTURE_URL: `http://127.0.0.1:${fixture.address().port}`, ECHOFLOW_ARTIFACT_DIR: dir, ECHOFLOW_AUDIT_DIR: dir }, stderr: 'pipe' }));
    const call = args => client.callTool({ name: 'browser', arguments: args });
    assert.equal((await call({ action: 'observe' })).isError, true);
    const steps = [];
    assert.deepEqual(await acceptanceFlow(call, dir, steps), { confirmed: true, downloaded: true, reset: true });
    assert.equal(steps.length, 7);
    const audit = (await readFile(join(dir, 'browser.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(audit.length, 7);
    assert.equal(audit[4].state.success, 'true');
    assert.equal(audit[6].state.value, '');
    assert.equal((await call({ action: 'fill' })).isError, true);
    const fill = { action: 'fill', selector: '#message', text: 'EchoFlow OK',
      expect: { selector: '#message', kind: 'value', equals: 'EchoFlow OK' } };
    const submit = { action: 'click', selector: 'button[type=submit]',
      expect: { selector: '#result', kind: 'text', equals: 'SUCESSO: EchoFlow OK' } };
    assert.equal((await call({ action: 'verified_steps', steps: [{ ...fill, expect: { ...fill.expect, equals: 'unexpected' } }, submit] })).isError, true);
    assert.equal((await call({ action: 'observe' })).structuredContent.success, 'false');
    assert.equal((await call({ action: 'verified_steps', steps: [fill, submit] })).structuredContent.success, 'true');
    await call({ action: 'close' });
    assert.equal((await call({ action: 'observe' })).isError, true);
  } finally {
    await client.callTool({ name: 'browser', arguments: { action: 'close' } }).catch(() => {});
    await client.close(); await new Promise(resolve => fixture.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
