// Live executor check on the REAL desktop (Windows): 25 instructions on fixture /desktop, outer observer records the clicked element.
// Usage: node scripts/executor/live-eval.mjs <vision|router> <claude|ollama|agy> <model> <out.json>   (moves the real mouse)

import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createAcceptanceServer } from '../acceptance-server.mjs';
import { act } from './act.mjs';
import { createProvider } from '../grounding/providers.mjs';
const [mode, providerName, model, out] = process.argv.slice(2);
const fx = createAcceptanceServer(); fx.listen(0,'127.0.0.1'); await once(fx,'listening');
const browser = await chromium.launch({ headless:false, args:['--start-maximized'] });
const ctx = await browser.newContext({ viewport:null, acceptDownloads:true }); const page = await ctx.newPage();
const seen = []; await page.exposeFunction('rec', id => seen.push(id));
await page.goto(`http://127.0.0.1:${fx.address().port}/desktop`);
await page.evaluate(() => document.addEventListener('pointerdown', e => window.rec(e.target.closest('[id]')?.id ?? e.target.tagName), true));
const cdp = await ctx.newCDPSession(page); const { windowId } = await cdp.send('Browser.getWindowForTarget');
await cdp.send('Browser.setWindowBounds', { windowId, bounds:{ windowState:'maximized' } });
const title = 'EchoFlowLive' + Date.now(); await page.evaluate(t => document.title = t, title);
execFileSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File','scripts/desktop/win-raise.ps1','-Title',title]);
const client = new Client({ name:'live-exec', version:'0.1.0' });
await client.connect(new StdioClientTransport({ command: process.execPath, args:['dist/index.js'], env:{ ...process.env, ECHOFLOW_DESKTOP:'1' } }));
await client.callTool({ name:'desktop', arguments:{ action:'open' } });
// Safety: prove the fixture is under the pointer before any click.
await client.callTool({ name:'desktop', arguments:{ action:'move', x:960, y:540 } });
if (!(await page.evaluate(() => window.__echoflow.lastPointer))) throw new Error('fixture not under pointer');
const cases = [...Array.from({length:20},(_,i)=>({ ins:`clique no botão "T${i+1}"`, want:`target-${i}` })),
  { ins:'clique no botão "Confirmar"', want:'submit-btn' }, { ins:'clique no botão "Reiniciar"', want:'reset-btn' },
  { ins:'clique no link "Baixar CSV de teste"', want:'download-link' }, { ins:'clique no botão "Duplo clique"', want:'dblclick-target' },
  { ins:'clique na caixa "Soltar aqui"', want:'drag-end' }];
const provider = createProvider(providerName, model ? { model } : {});
const rows = [];
for (const c of cases) {
  const before = seen.length; let res, err = null;
  try { res = await act({ client, instruction: c.ins, provider, window: title, capabilities: { uia: mode !== 'vision', code: false } }); }
  catch (e) { err = e.message; }
  await page.waitForTimeout(250);
  const got = seen.slice(before);
  rows.push({ ins: c.ins, want: c.want, got: got.at(-1) ?? null, hit: got.includes(c.want) && got.length === 1, method: res?.method ?? null, latencyMs: res?.latencyMs ?? null, err });
}
await client.callTool({ name:'desktop', arguments:{ action:'stop' } }).catch(()=>{});
await client.close(); await browser.close(); fx.close();
writeFileSync(out, JSON.stringify(rows, null, 2));
const hits = rows.filter(r => r.hit).length;
console.log(JSON.stringify({ mode, providerName, model, hits, n: rows.length, wrongClicks: rows.filter(r => r.got && !r.hit).length, meanLatencyMs: Math.round(rows.reduce((s,r)=>s+(r.latencyMs??0),0)/rows.length), methods: rows.reduce((m,r)=>(m[r.method]=(m[r.method]||0)+1,m),{}) }));
