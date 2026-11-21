import { chromium, type Browser, type Page } from 'playwright';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

export function registerBrowser(server: McpServer) {
  const origin = new URL(process.env.ECHOFLOW_FIXTURE_URL ?? 'http://127.0.0.1:4317').origin;
  if (new URL(origin).hostname !== '127.0.0.1') throw new Error('Fixture must use IPv4 loopback');
  let browser: Browser | undefined;
  let page: Page | undefined;
  let busy = false;
  let auditSequence = 0;
  const close = async () => { await browser?.close(); browser = undefined; page = undefined; };
  server.registerTool('browser', {
    description: 'Operate an isolated local fixture browser. Actions: open, fill, click, download, observe, close. Use verified_steps for up to five click/fill steps with exact text/value postconditions. Stops on the first mismatch. Browser automation only, not OS input.',
    inputSchema: { action: z.enum(['open', 'fill', 'click', 'download', 'observe', 'close', 'verified_steps']),
      steps: z.array(z.object({ action: z.enum(['click', 'fill']), selector: z.string().min(1).max(200), text: z.string().max(2000).optional(), expect: z.object({ selector: z.string().min(1).max(200), kind: z.enum(['text', 'value']), equals: z.string().max(2000) }) })).min(1).max(5).optional(),
      selector: z.string().max(200).optional(), text: z.string().max(2000).optional() },
  }, async ({ action, selector, text, steps }) => {
    if (busy) return { isError: true, content: [{ type: 'text', text: 'Browser is busy' }] };
    busy = true;
    const started = Date.now();
    try {
      if (action === 'close') { await close(); return { content: [{ type: 'text', text: 'closed' }] }; }
      if (action === 'open') {
        await close();
        browser = await chromium.launch({ headless: process.env.ECHOFLOW_HEADED !== '1' });
        const context = await browser.newContext({ acceptDownloads: true });
        await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
        page = await context.newPage(); page.setDefaultTimeout(10000);
        await page.goto(origin, { waitUntil: 'load' });
      }
      if (!page) throw new Error('Call open first');
      let downloadReport = {};
      if (action === 'verified_steps') {
        if (!steps || steps.some(step => step.action === 'fill' && step.text === undefined)) throw new Error('Provide steps and text for every fill');
        for (const [index, step] of steps.entries()) {
          const target = page.locator(step.selector);
          if (step.action === 'fill') await target.fill(step.text!);
          else await target.click();
          const observed = page.locator(step.expect.selector);
          const actual = step.expect.kind === 'value' ? await observed.inputValue() : await observed.textContent();
          if (actual !== step.expect.equals) throw new Error(`Step ${index + 1} acted but its postcondition failed; observe before retrying`);
        }
      }
      if (action === 'fill') {
        if (!selector || text === undefined) throw new Error('fill requires selector and text');
        await page.locator(selector).fill(text);
      }
      if (action === 'click') {
        if (!selector) throw new Error('click requires selector');
        await page.locator(selector).click();
      }
      if (action === 'download') {
        if (!selector) throw new Error('download requires selector');
        const pending = page.waitForEvent('download');
        const [download] = await Promise.all([pending, page.locator(selector).click()]);
        const dir = resolve(process.env.ECHOFLOW_ARTIFACT_DIR ?? 'artifacts'); await mkdir(dir, { recursive: true });
        const path = resolve(dir, 'echoflow-sample.csv'); await download.saveAs(path);
        const bytes = await readFile(path);
        downloadReport = { download: { path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') } };
      }
      const state = { method: 'playwright-browser', desktopInput: false, url: page.url(),
        value: await page.locator('#message').inputValue(),
        result: await page.locator('#result').textContent(),
        success: await page.locator('#result').getAttribute('data-success'), ...downloadReport };
      const screenshot = await page.screenshot({ type: 'png' });
      if (process.env.ECHOFLOW_AUDIT_DIR) {
        const dir = resolve(process.env.ECHOFLOW_AUDIT_DIR); await mkdir(dir, { recursive: true });
        const file = `${String(auditSequence++).padStart(3, '0')}-${action}.png`;
        await writeFile(resolve(dir, file), screenshot);
        await appendFile(resolve(dir, 'browser.jsonl'), JSON.stringify({ timestamp: new Date().toISOString(),
          action: { action, selector, text, steps }, state, durationMs: Date.now() - started, screenshot: file }) + '\n');
      }
      return { structuredContent: state, content: [{ type: 'text', text: JSON.stringify(state) },
        { type: 'image', data: screenshot.toString('base64'), mimeType: 'image/png' }] };
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }] };
    } finally { busy = false; }
  });
  return close;
}
