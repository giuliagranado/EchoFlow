import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { chromium } from 'playwright';
import { createAppServer } from '../app/server.mjs';
import { computePngAhash, validateTask } from '../scripts/task.mjs';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function makeTinyPng() {
  const width = 8;
  const height = 8;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 3);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      raw[row + 1 + x * 3] = 56;
      raw[row + 1 + x * 3 + 1] = 189;
      raw[row + 1 + x * 3 + 2] = 248;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

test('EchoFlow app: a late stop answer about an old run leaves Stop usable for the current run', { timeout: 60000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-e2e-stop-'));
  const app = createAppServer({
    port: 0,
    runsDir: join(dir, 'runs'),
    tasksDir: join(dir, 'tasks'),
    listMonitors: async () => ({ monitors: [{ id: 0, primary: true, width: 1920, height: 1080 }], source: 'mock' }),
    onDesktopStop: async () => ({ ok: true, called: true }),
  });
  let browser;
  try {
    await app.start();
    browser = await chromium.launch({ headless: true });
    const page = await (await browser.newContext()).newPage();
    const run = id => ({ id, status: 'running', mode: 'desktop', harness: 'claude', monitor: 0, goal: id, criterion: 'ok', startedAt: new Date().toISOString() });
    let answerOldStop;
    const oldStopHeld = new Promise(resolve => { answerOldStop = resolve; });
    // Every run request is mocked, so no agent starts.
    await page.route('**/api/**', async route => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/api/preflight') return route.fulfill({ json: { ready: true, harnesses: { claude: { available: true }, codex: { available: true } } } });
      if (pathname === '/api/plan/prepare') {
        return route.fulfill({
          json: {
            goal: 'Segunda tarefa',
            mode: 'desktop',
            monitor: 0,
            source: 'ai',
            stepsPlan: ['Etapa 1', 'Etapa 2'],
            criterion: 'ok',
            checklist: [],
            warnings: [],
            selectedMemories: [],
            candidateMemories: [],
          },
        });
      }
      if (pathname === '/api/health') return route.fulfill({ json: { ok: true, activeRunId: 'run-a' } });
      if (pathname === '/api/runs/run-a') return route.fulfill({ json: { run: run('run-a') } });
      if (pathname === '/api/runs') return route.fulfill({ json: { run: run('run-b') } });
      if (pathname.endsWith('/events')) return route.fulfill({ contentType: 'text/event-stream', body: ': open\n\n' });
      if (pathname === '/api/runs/run-a/stop') {
        await oldStopHeld;
        return route.fulfill({ json: { ok: true, id: 'run-a', status: 'stopped' } });
      }
      return route.continue();
    });
    await page.goto(app.url);
    await page.waitForSelector('#stop-run-btn:not([hidden])');
    await page.click('#stop-run-btn');
    assert.equal(await page.textContent('#stop-run-label'), 'Parando…');

    await page.fill('#goal-input', 'Segunda tarefa');
    await page.click('#start-task-btn');
    await page.check('#criterion-confirm-checkbox');
    await page.click('#confirm-start-btn');
    await page.waitForFunction(() => document.querySelector('#live-title')?.textContent === 'run-b');
    assert.equal(await page.textContent('#stop-run-label'), 'Parar');

    answerOldStop();
    await page.waitForFunction(() => document.querySelector('#toast-banner')?.textContent?.includes('execução anterior'));
    assert.equal(await page.isVisible('#stop-run-btn'), true);
    assert.equal(await page.isEnabled('#stop-run-btn'), true);
    assert.equal(await page.isVisible('#run-outcome'), false);
    assert.match(await page.title(), /^Em execução/);
  } finally {
    await browser?.close().catch(() => {});
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('EchoFlow app UI smoke test (headless Chromium): loads, transit-map dark theme, DeskLens, 3 sections and their steps render', { timeout: 60000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-e2e-app-'));
  const tasksDir = join(dir, 'tasks');
  const auditDir = join(dir, 'live-audit');
  await mkdir(tasksDir, { recursive: true });
  await mkdir(auditDir, { recursive: true });

  const png = makeTinyPng();
  const hash = computePngAhash(png);
  const sampleTask = {
    version: '1.0',
    name: 'demo-preview-ui',
    goal: 'Digitar EchoFlow OK e pressionar Enter',
    tool: 'desktop',
    start: { platform: process.platform, notes: 'UI smoke fixture' },
    steps: [
      { args: { action: 'open', monitor: 0 }, expect: { hash, threshold: 16 } },
      { args: { action: 'type', text: 'EchoFlow OK' }, expect: { hash, threshold: 16 } },
      { args: { action: 'key', keys: ['Enter'] }, expect: { hash, threshold: 16 } },
      { args: { action: 'key', keys: ['Delete'] }, expect: { hash, threshold: 16 } },
    ],
    done: {
      criterion: 'Texto digitado e confirmado',
      check: { type: 'desktop_hash', hash, threshold: 16 },
      confirmed: true,
    },
    history: [{ timestamp: new Date().toISOString(), event: 'recorded', tool: 'desktop', stepsCount: 4 }],
  };
  validateTask(sampleTask);
  await writeFile(join(tasksDir, 'demo-preview-ui.json'), JSON.stringify(sampleTask, null, 2));
  await mkdir(join(tasksDir, 'demo-preview-ui.assets'), { recursive: true });
  await writeFile(join(tasksDir, 'demo-preview-ui.assets', 'step-001.png'), png);

  let stopCalled = false;
  const app = createAppServer({
    port: 0,
    runsDir: join(dir, 'runs'),
    tasksDir,
    listMonitors: async () => ({
      monitors: [
        { id: 0, primary: true, width: 1920, height: 1080, deviceName: 'DISPLAY1' },
        { id: 1, primary: false, width: 2560, height: 1440, deviceName: 'DISPLAY2' },
      ],
      source: 'mock-list_monitors',
    }),
    onDesktopStop: async () => {
      stopCalled = true;
      return { ok: true, called: true };
    },
  });

  let browser;
  try {
    await app.start();
    // Attach an active run so the Live screen automatically receives SSE updates on load.
    await writeFile(join(auditDir, '001-open.png'), png);
    app.attachRun({
      id: 'ui-live-run',
      status: 'running',
      mode: 'desktop',
      harness: 'claude',
      monitor: 0,
      goal: 'Execução ao vivo de fumaça',
      criterion: 'Captura recebida via SSE',
      auditDir,
    });

    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();

    const pageErrors = [];
    page.on('pageerror', err => pageErrors.push(String(err)));

    await page.goto(app.url, { waitUntil: 'networkidle' });

    await page.waitForFunction(() => getComputedStyle(document.querySelector("#desklens")).opacity === "1");

    // Theme checks: dark ink ground (#0b0d11), hairline panels (#11141a), DeskLens active without overlapping nav
    const theme = await page.evaluate(() => {
      const bodyStyle = getComputedStyle(document.body);
      const barStyle = getComputedStyle(document.querySelector('.top-bar'));
      const lens = document.querySelector('#desklens');
      const lensTag = document.querySelector('#desklens-tag').getBoundingClientRect();
      const navRect = document.querySelector('.screen-nav').getBoundingClientRect();
      return {
        bodyBg: bodyStyle.backgroundColor,
        barBorder: barStyle.borderBottomWidth,
        lensOpacity: getComputedStyle(lens).opacity,
        lensOverlapsNav: lensTag.bottom > navRect.top + 1,
        fontFamily: bodyStyle.fontFamily,
      };
    });
    assert.equal(theme.bodyBg, 'rgb(11, 13, 17)');
    assert.equal(theme.barBorder, '1px');
    assert.equal(theme.lensOpacity, '1');
    assert.equal(theme.lensOverlapsNav, false);
    assert.match(theme.fontFamily, /Archivo/i);

    // prefers-reduced-motion collapses transitions
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const reducedDur = await page.evaluate(() => Number.parseFloat(getComputedStyle(document.querySelector('.desklens')).transitionDuration));
    assert.ok(Number.isFinite(reducedDur) && reducedDur <= 0.001);
    await page.emulateMedia({ reducedMotion: 'no-preference' });

    // Three sections; confirm and review are steps inside them; settings drawer is collapsible.
    assert.equal(await page.locator('.nav-tab').count(), 3);
    // Stop is reachable from every screen while a run is active.
    assert.equal(await page.isVisible('#stop-run-btn'), true);
    if (await page.isVisible('#preflight-card')) {
      await page.click('#preflight-close-btn');
    }
    assert.equal(await page.isVisible('#preflight-card'), false);
    await page.click('#preflight-toggle-btn');
    assert.equal(await page.isVisible('#preflight-card'), true);
    assert.equal(await page.locator('.nav-tab.is-active').count(), 0);
    assert.match(await page.textContent('#preflight-toggle-btn') ?? '', /^Configur/);
    await page.click('#preflight-close-btn');
    assert.equal(await page.isVisible('#preflight-card'), false);

    // NOVA TAREFA: descrever
    await page.waitForSelector('#screen-new:not([hidden])');
    await page.click('#start-task-btn');
    assert.equal(await page.isVisible('#goal-error'), true);
    assert.equal(await page.getAttribute('#goal-input', 'aria-invalid'), 'true');
    await page.fill('#goal-input', 'Meu texto');
    assert.equal(await page.isVisible('#goal-error'), false);
    // An example never throws away what the user typed.
    await page.click('.example >> nth=0');
    assert.match(await page.inputValue('#goal-input'), /LibreOffice Calc/);
    assert.equal(await page.getAttribute('.example >> nth=0', 'aria-pressed'), 'true');
    await page.click('#toast-banner button');
    assert.equal(await page.inputValue('#goal-input'), 'Meu texto');
    assert.equal(await page.getAttribute('.example >> nth=0', 'aria-pressed'), 'false');
    const monitorOptions = await page.locator('#monitor-select option').count();
    assert.equal(monitorOptions, 2);
    await page.fill('#goal-input', 'Preencher o campo EchoFlow OK e baixar o CSV');
    await page.selectOption('#harness-select', 'claude');
    await page.selectOption('#mode-select', 'desktop');
    await page.selectOption('#monitor-select', '1');
    await page.press('#goal-input', 'Control+Enter');

    // NOVA TAREFA: confirmar plano adaptado (sem campo manual de critério)
    await page.waitForSelector('#screen-confirm:not([hidden])');
    assert.equal(await page.getAttribute('#tab-new', 'aria-selected'), 'true');
    assert.equal(await page.getAttribute('#tab-new', 'aria-controls'), 'screen-confirm');
    assert.equal(await page.isVisible('#confirm-limits'), true);
    assert.equal(await page.isVisible('#stop-run-btn'), true);
    assert.equal(await page.locator('#criterion-input').count(), 0);
    const stepInputs = page.locator('#confirm-steps-list .confirm-step-input');
    assert.ok((await stepInputs.count()) >= 2);
    assert.match(await stepInputs.nth(0).inputValue(), /Preencher o campo EchoFlow OK/);
    assert.equal(await page.isDisabled('#confirm-start-btn'), true);
    await page.check('#criterion-confirm-checkbox');
    assert.equal(await page.isDisabled('#confirm-start-btn'), false);

    // AO VIVO (PDF-40)
    await page.click('#tab-live');
    await page.waitForSelector('#screen-live:not([hidden])');
    await appendFile(join(auditDir, 'desktop.jsonl'), JSON.stringify({
      timestamp: new Date().toISOString(),
      step: 1,
      action: 'open',
      params: { action: 'open', monitor: 0 },
      after: '001-open.png',
      durationMs: 42,
      ok: true,
    }) + '\n');

    await page.waitForSelector('#live-steps-list .step-row');
    await page.waitForSelector('#live-screenshot-img:not([hidden])');
    // Route map: the `open` step is a station on the code line.
    assert.equal(await page.locator('#route-svg .route-station').count(), 1);
    assert.equal(await page.textContent('#stat-code'), '1');
    assert.equal(await page.textContent('#stat-vision'), '0');
    assert.equal(await page.isVisible('#stop-run-btn'), true);
    // The step list follows new steps, keeps its place when a step is picked, and can follow again.
    const steps = Array.from({ length: 11 }, (_, i) => JSON.stringify({
      timestamp: new Date().toISOString(), step: i + 2, action: 'wait', params: { action: 'wait', ms: 10 },
      after: '001-open.png', durationMs: 10, ok: true,
    }));
    await appendFile(join(auditDir, 'desktop.jsonl'), steps.join('\n') + '\n');
    await page.waitForFunction(() => document.querySelectorAll('#live-steps-list .step-row').length === 12);
    const listGap = () => page.$eval('#live-steps-list', el => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight));
    assert.ok(await page.$eval('#live-steps-list', el => el.scrollHeight > el.clientHeight + 100));
    assert.ok(await listGap() <= 1);
    await page.$eval('#live-steps-list', el => { el.scrollTop = 120; });
    await page.$eval('#live-steps-list li:nth-child(4) .step-row', el => { el.focus({ preventScroll: true }); el.click(); });
    assert.equal(await page.$eval('#live-steps-list', el => Math.round(el.scrollTop)), 120);
    assert.equal(await page.$eval('#live-steps-list li:nth-child(4) .step-row', el => el === document.activeElement), true);
    assert.equal(await page.isChecked('#follow-live-checkbox'), false);
    await page.check('#follow-live-checkbox');
    assert.ok(await listGap() <= 1);
    // A failed stop must leave the button (and Esc) usable for another try.
    await page.route('**/api/runs/*/stop*', route => route.fulfill({
      status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'falha simulada' }),
    }), { times: 1 });
    await page.click('#stop-run-btn');
    await page.waitForFunction(() => document.querySelector('#toast-banner')?.textContent?.includes('falha simulada'));
    assert.equal(stopCalled, false);
    assert.equal(await page.isEnabled('#stop-run-btn'), true);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#outcome-title')?.textContent === 'Execução parada');
    assert.equal(stopCalled, true);
    assert.equal(await page.isVisible('#stop-run-btn'), false);
    assert.equal(await page.textContent('#stop-run-label'), 'Parar');

    // The outcome says what happened and offers the next step.
    assert.equal(await page.textContent('#outcome-title'), 'Execução parada');
    assert.match(await page.textContent('#outcome-text') ?? '', /^12 passos/);
    assert.match(await page.title(), /^Parada pelo usuário/);
    await page.fill('#save-task-name', 'tarefa-e2e');
    await page.press('#save-task-name', 'Enter');
    await page.waitForSelector('#save-run-done:not([hidden])');
    assert.match(await page.textContent('#save-run-done-text') ?? '', /12 passos/);
    assert.equal(await page.isVisible('#save-run-bar'), false);

    // TAREFAS SALVAS (PDF-41)
    await page.click('#tab-saved');
    await page.waitForSelector('#screen-saved:not([hidden])');
    await page.waitForSelector('[data-preview-task-id="demo-preview-ui"]');
    await page.click('[data-preview-task-id="demo-preview-ui"]');

    // TAREFAS SALVAS: revisar antes de repetir (PDF-43)
    await page.waitForSelector('#screen-preview:not([hidden])');
    assert.equal(await page.getAttribute('#tab-saved', 'aria-selected'), 'true');
    const mutatingItems = await page.locator('#preview-steps-list .preview-step.alters-content').count();
    assert.equal(mutatingItems, 3);
    const previewText = await page.locator('#preview-steps-list').textContent();
    assert.match(previewText ?? '', /altera conteúdo/);
    const thumbCount = await page.locator('#preview-steps-list .preview-thumb img').count();
    assert.equal(thumbCount, 1);
    assert.match(previewText ?? '', /Digitar/);

    // Confirmation gate on preview replay button
    assert.equal(await page.isDisabled('#preview-replay-btn'), true);
    await page.check('#preview-confirm-checkbox');
    assert.equal(await page.isDisabled('#preview-replay-btn'), false);

    // Delete saved task from Saved screen
    await page.click('#preview-back-btn');
    await page.waitForSelector('#screen-saved:not([hidden])');
    await page.click('[data-delete-task-id="demo-preview-ui"]');
    await page.waitForFunction(() => document.querySelectorAll('[data-delete-task-id="demo-preview-ui"]').length === 0);

    assert.deepEqual(pageErrors, []);
  } finally {
    await browser?.close().catch(() => {});
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('EchoFlow app theme: dark by default (even with a light system preference), light toggle is saved and applied before first paint', { timeout: 60000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-e2e-theme-'));
  const app = createAppServer({
    port: 0,
    runsDir: join(dir, 'runs'),
    tasksDir: join(dir, 'tasks'),
    listMonitors: async () => ({ monitors: [{ id: 0, primary: true, width: 1920, height: 1080 }], source: 'mock' }),
    onDesktopStop: async () => ({ ok: true, called: true }),
  });
  let browser;
  try {
    await app.start();
    browser = await chromium.launch({ headless: true });
    const run = { id: 'run-theme', status: 'running', mode: 'desktop', harness: 'claude', monitor: 0, goal: 'Tema', criterion: 'ok', startedAt: new Date().toISOString() };
    // Every run request is mocked, so no agent starts.
    const mockRun = page => page.route('**/api/**', route => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/api/preflight') return route.fulfill({ json: { ready: true, harnesses: { claude: { available: true }, codex: { available: true } } } });
      if (pathname === '/api/health') return route.fulfill({ json: { ok: true, activeRunId: run.id } });
      if (pathname === `/api/runs/${run.id}`) return route.fulfill({ json: { run } });
      if (pathname.endsWith('/events')) return route.fulfill({ contentType: 'text/event-stream', body: ': open\n\n' });
      return route.continue();
    });
    const themeState = () => ({
      attr: document.documentElement.getAttribute('data-theme'),
      bodyBg: getComputedStyle(document.body).backgroundColor,
      themeColor: document.querySelector('meta[name="theme-color"]').content,
      colorScheme: getComputedStyle(document.documentElement).colorScheme,
      label: document.querySelector('#theme-toggle').getAttribute('aria-label'),
    });

    const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: 'light' });
    // Records the theme at the moment <body> is inserted, i.e. before the first paint.
    await context.addInitScript(() => {
      new MutationObserver((_, observer) => {
        if (!document.body) return;
        window.__themeAtBody = document.documentElement.getAttribute('data-theme');
        observer.disconnect();
      }).observe(document, { childList: true, subtree: true });
    });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', err => pageErrors.push(String(err)));
    await mockRun(page);
    await page.goto(app.url);
    await page.waitForSelector('#stop-run-btn:not([hidden])');

    const dark = await page.evaluate(themeState);
    assert.equal(dark.attr, null);
    assert.equal(dark.bodyBg, 'rgb(11, 13, 17)');
    assert.equal(dark.themeColor, '#0b0d11');
    assert.equal(dark.colorScheme, 'dark');
    assert.equal(dark.label, 'Usar tema claro');

    // Let the top bar finish making room for the DeskLens tag, so Stop's position can be compared exactly.
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.top-bar')).paddingTop === '28px');
    const toggleBox = await page.locator('#theme-toggle').boundingBox();
    assert.ok(toggleBox.width >= 40 && toggleBox.height >= 40);
    // The toggle never covers or moves Stop during a run.
    const stopBefore = await page.locator('#stop-run-btn').boundingBox();
    await page.click('#theme-toggle');
    const stopAfter = await page.locator('#stop-run-btn').boundingBox();
    assert.deepEqual(stopAfter, stopBefore);
    assert.ok(toggleBox.x + toggleBox.width <= stopBefore.x || toggleBox.y + toggleBox.height <= stopBefore.y);

    const light = await page.evaluate(themeState);
    assert.equal(light.attr, 'light');
    assert.equal(light.bodyBg, 'rgb(243, 246, 244)');
    assert.equal(light.themeColor, '#f3f6f4');
    assert.equal(light.colorScheme, 'light');
    assert.equal(light.label, 'Usar tema escuro');
    assert.equal(await page.evaluate(() => localStorage.getItem('echoflow-theme')), 'light');

    await page.reload();
    await page.waitForSelector('#stop-run-btn:not([hidden])');
    assert.equal(await page.evaluate(() => window.__themeAtBody), 'light');
    assert.deepEqual(await page.evaluate(themeState), light);

    // Back to dark, which is also saved.
    await page.click('#theme-toggle');
    await page.reload();
    assert.equal(await page.evaluate(() => window.__themeAtBody), null);
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(11, 13, 17)');

    // No sideways scroll at 320px, in either theme, during a run.
    await page.setViewportSize({ width: 320, height: 700 });
    for (let i = 0; i < 2; i++) {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
      const stop = await page.locator('#stop-run-btn').boundingBox();
      const toggle = await page.locator('#theme-toggle').boundingBox();
      assert.ok(stop.x + stop.width <= 320 && toggle.x + toggle.width <= 320);
      await page.click('#theme-toggle');
    }
    assert.deepEqual(pageErrors, []);
    await context.close();

    // Storage blocked: dark by default, the toggle still works for this visit, nothing throws.
    const blocked = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    await blocked.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('blocked', 'SecurityError'); } });
    });
    const blockedPage = await blocked.newPage();
    const blockedErrors = [];
    blockedPage.on('pageerror', err => blockedErrors.push(String(err)));
    await mockRun(blockedPage);
    await blockedPage.goto(app.url);
    await blockedPage.waitForSelector('#stop-run-btn:not([hidden])');
    assert.equal(await blockedPage.evaluate(() => document.documentElement.getAttribute('data-theme')), null);
    await blockedPage.click('#theme-toggle');
    assert.equal(await blockedPage.evaluate(() => document.documentElement.getAttribute('data-theme')), 'light');
    assert.deepEqual(blockedErrors, []);
    await blocked.close();
  } finally {
    await browser?.close().catch(() => {});
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
