import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DesktopSession, desktopSchema, registerDesktop } from '../dist/desktop.js';
import { gradeDesktopAcceptance } from '../scripts/desktop-acceptance.mjs';
import { collectEvidenceMetrics } from '../scripts/metrics.mjs';
const worker = `const r=require('readline').createInterface({input:process.stdin});r.on('line',l=>{const a=JSON.parse(l);if(a.action==='wait')return;if(a.action==='type')return console.log(JSON.stringify({ok:false,error:'permission revoked'}));console.log(JSON.stringify({ok:true,action:a.action}));});`;
const imgWorker = `const r=require('readline').createInterface({input:process.stdin});const png=Buffer.from('fake-png').toString('base64');r.on('line',l=>{const a=JSON.parse(l);console.log(JSON.stringify({ok:true,action:a.action,image:png}));});`;
const make = (limits={steps:100,sessionMs:5000,requestMs:1000}, auditDir=undefined, harness='test-harness', script=worker) => new DesktopSession(process.execPath,['-e',script],limits,auditDir,harness);
test('rejects invalid desktop commands before input injection', () => {
 for(const a of [{action:'click'},{action:'drag',x:0,y:0},{action:'type'},{action:'key',keys:['shell']},{action:'wait',ms:5001},{action:'scroll'},{action:'click',x:-1,y:0}]) assert.equal(desktopSchema.safeParse(a).success,false);
 assert.equal(desktopSchema.safeParse({action:'key',keys:['Control','a']}).success,true);
});
test('desktop lifecycle, busy rejection and interrupting an in-flight request', async()=>{
 const s=make();
 try {
  await assert.rejects(s.execute({action:'screenshot'}),/open first/);
  assert.equal((await s.execute({action:'open'})).ok,true);
  const wait=s.execute({action:'wait'});
  const rejected=assert.rejects(wait,/Stopped/);
  await assert.rejects(s.execute({action:'click',x:1,y:1}),/busy/);
  await s.execute({action:'stop'}); await rejected;
  await assert.rejects(s.execute({action:'screenshot'}),/open first/);
  assert.equal((await s.execute({action:'open'})).ok,true);
 } finally{s.stop();}
});
test('step limit and worker failure revoke session',async()=>{
 const s=make({steps:1,sessionMs:5000,requestMs:1000});
 try{await s.execute({action:'open'}); await assert.rejects(s.execute({action:'screenshot'}),/action limit/);}finally{s.stop();}
 const failing=make();
 try{await failing.execute({action:'open'});await assert.rejects(failing.execute({action:'type',text:'x'}),/permission revoked/);await assert.rejects(failing.execute({action:'screenshot'}),/open first/);}finally{failing.stop();}
});
test('request timeout and session deadline stop further actions',async()=>{
 const s=make({steps:100,sessionMs:5000,requestMs:250});
 try{await s.execute({action:'open'});await assert.rejects(s.execute({action:'wait'}),/timed out/);await assert.rejects(s.execute({action:'screenshot'}),/open first/);}finally{s.stop();}
 const t=make({steps:100,sessionMs:500,requestMs:2000});
 try{await t.execute({action:'open'});await assert.rejects(t.execute({action:'wait'}),/time limit/);}finally{t.stop();}
});
test('records latency, trajectory jsonl, screenshots and stop/limit reasons', async () => {
 const dir = await mkdtemp(join(tmpdir(), 'echoflow-desktop-'));
 const s = make({ steps: 2, sessionMs: 5000, requestMs: 1000 }, dir, 'antigravity-test', imgWorker);
 try {
  const openRes = await s.execute({ action: 'open' });
  assert.equal(typeof openRes.durationMs, 'number');
  assert.equal(openRes.step, 1);
  assert.equal(openRes.screenshot, '001-open.png');
  const clickRes = await s.execute({ action: 'click', x: 10, y: 20 });
  assert.equal(clickRes.step, 2);
  assert.equal(clickRes.screenshot, '002-click.png');
  await assert.rejects(s.execute({ action: 'screenshot' }), /action limit/);
  const reopenRes = await s.execute({ action: 'open' });
  assert.equal(reopenRes.step, 1);
  assert.equal(reopenRes.screenshot, '003-open.png');
  const stopRes = await s.execute({ action: 'stop' });
  assert.equal(stopRes.reason, 'Stopped by caller');
  const lines = (await readFile(join(dir, 'desktop.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(lines.length, 5);
  assert.equal(lines[0].before, null);
  assert.equal(lines[0].after, '001-open.png');
  assert.equal(lines[1].before, '001-open.png');
  assert.equal(lines[1].after, '002-click.png');
  assert.equal(lines[1].platform, process.platform);
  assert.equal(lines[1].harness, 'antigravity-test');
  assert.equal(typeof lines[1].durationMs, 'number');
  assert.equal(lines[1].result.screenshot, '002-click.png');
  assert.equal(lines[2].ok, false);
  assert.equal(lines[2].stopReason, 'Desktop action limit reached');
  assert.equal(lines[4].ok, true);
  assert.equal(lines[4].stopReason, 'Stopped by caller');
  const img = await readFile(join(dir, '001-open.png'), 'utf8');
  assert.equal(img, 'fake-png');
 } finally {
  s.stop();
  await rm(dir, { recursive: true, force: true });
 }
});
test('gradeDesktopAcceptance requires permission, all actions, 20 targets, download, reset and stop', () => {
 const actions = ['open','move','click','double_click','right_click','type','key','scroll','drag','wait','screenshot'];
 const auditRecords = [
  ...actions.map((action, i) => ({ action, ok: true, after: `${String(i + 1).padStart(3, '0')}-${action}.png`, durationMs: action === 'open' ? 2500 : 180 })),
  { action: 'stop', ok: true, durationMs: 1, stopReason: 'Stopped by caller' },
  { action: 'screenshot', ok: false, durationMs: 0, stopReason: 'Stopped by caller', error: 'Desktop is stopped; call open first' },
 ];
 const base = {
  openState: { inputGranted: true, grantedDevices: 3 },
  domState: {
   confirmedValue: 'EchoFlow OK',
   confirmedSuccess: 'true',
   resetValue: '',
   resetSuccess: 'false',
   hits: Array.from({ length: 20 }, (_, i) => i),
   events: { dblclick: true, contextmenu: true, drag: true, scroll: true },
  },
  downloadBytes: Buffer.from('id,name\n1,EchoFlow\n'),
  auditRecords,
  postStopError: true,
 };
 const ok = gradeDesktopAcceptance(base);
 assert.equal(ok.success, true);
 assert.equal(ok.targetsHit, 20);
 assert.equal(ok.latency.openDurationMs, 2500);
 assert.equal(ok.latency.count, actions.length - 1);
 assert.equal(ok.latency.underOneSecondCount, actions.length - 1);
 assert.equal(gradeDesktopAcceptance({ ...base, openState: { inputGranted: false, grantedDevices: 0 } }).success, false);
 assert.equal(gradeDesktopAcceptance({ ...base, domState: { ...base.domState, hits: Array.from({ length: 19 }, (_, i) => i) } }).success, false);
 assert.equal(gradeDesktopAcceptance({ ...base, postStopError: false }).success, false);
});
test('collectEvidenceMetrics summarizes all versioned reports and builds markdown table', async () => {
 const { rows, markdown } = await collectEvidenceMetrics();
 const legacy = rows.filter(r => !/-(browser|desktop)-(win|ubuntu)|desktop-windows-/.test(r.id));
 assert.equal(legacy.length, 27);
 assert.equal(legacy.filter(r => r.success).length, 25);
 // Published Claude Code / Antigravity batteries are complete 10-attempt samples.
 for (const prefix of ['claude-browser-win-', 'agy-browser-win-', 'claude-desktop-win-', 'agy-desktop-win-']) {
  const battery = rows.filter(r => r.id.startsWith(prefix));
  if (battery.length) { assert.equal(battery.length, 10); assert.ok(battery.every(r => r.platform === 'win32' && r.inputTokens > 0)); }
 }
 const agyUbuntu = rows.filter(r => r.id.startsWith('agy-desktop-ubuntu-'));
 assert.equal(agyUbuntu.length, 10);
 assert.equal(agyUbuntu.filter(r => r.success).length, 9);
 assert.ok(agyUbuntu.every(r => r.platform === 'linux' && r.mode === 'xdg-desktop-portal (autônomo)'));
 const scale125 = rows.find(r => r.id === 'desktop-ubuntu-125');
 assert.equal(rows.find(r=>r.id==='codex-desktop-autonomous-ubuntu').mode, 'xdg-desktop-portal (autônomo)');
 assert.equal(rows.filter(r=>r.id.startsWith('desktop-repeat-')).length, 10);
 assert.equal(rows.find(r=>r.id==='codex-dual-autonomous-ubuntu').mode,'xdg-desktop-portal (autônomo, 2 telas)');
 const dualRepeat = rows.filter(r=>r.id.startsWith('dual-repeat-'));
 assert.equal(dualRepeat.length, 10);
 assert.equal(dualRepeat.filter(r=>r.success).length, 9);
 assert.equal(rows.find(r=>r.id==='dual-repeat-10').success,false);
 assert.ok(dualRepeat.every(r=>r.mode==='xdg-desktop-portal (autônomo, 2 telas)'));
 assert.equal(scale125.steps, 42);
 assert.equal(scale125.avgActionMs, 261);
 assert.match(markdown, /\| Execução \| Data \(UTC\) \|/);
 assert.match(markdown, /\| desktop-ubuntu-100 \|/);
});
test('windows desktop worker script exists and passes PowerShell parser and unit suite on Windows', async () => {
 await access('scripts/desktop/windows.ps1');
 await access('test/windows-desktop.ps1');
 if (process.platform === 'win32') {
  const psCmd = "$e=$null; [void][System.Management.Automation.Language.Parser]::ParseFile('scripts/desktop/windows.ps1',[ref]$null,[ref]$e); if($e.Count){throw ($e -join '; ')}";
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], { stdio: 'pipe' });
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'test/windows-desktop.ps1'], { stdio: 'pipe' });
 }
});

test('stop delivers graceful stop JSON on stdin so worker can release held inputs before termination', async () => {
 const dir = await mkdtemp(join(tmpdir(), 'echoflow-stop-graceful-'));
 const marker = join(dir, 'released.txt');
 const gracefulWorker = `
  const fs = require('node:fs');
  const r = require('node:readline').createInterface({ input: process.stdin });
  r.on('line', l => {
   const a = JSON.parse(l);
   if (a.action === 'stop') { fs.writeFileSync(${JSON.stringify(marker)}, 'released'); process.exit(0); }
   console.log(JSON.stringify({ ok: true, action: a.action }));
  });
 `;
 const s = make({ steps: 100, sessionMs: 5000, requestMs: 1000 }, undefined, 'test-harness', gracefulWorker);
 try {
  assert.equal((await s.execute({ action: 'open' })).ok, true);
  const stopRes = await s.execute({ action: 'stop' });
  assert.equal(stopRes.ok, true);
  let released = '';
  for (let i = 0; i < 40; i++) {
   released = await readFile(marker, 'utf8').catch(() => '');
   if (released === 'released') break;
   await new Promise(r => setTimeout(r, 15));
  }
  assert.equal(released, 'released');
 } finally {
  s.stop();
  await rm(dir, { recursive: true, force: true });
 }
});

test('serializes input through screenshot persistence and rejects stale results after stop', async()=>{
 const {writeFile} = await import('node:fs/promises');
 const dir=await mkdtemp(join(tmpdir(),'echo-slow-audit-'));
 let enter,release;
 const entered=new Promise(r=>{enter=r;});
 const gate=new Promise(r=>{release=r;});
 const slowWrite=async(...args)=>{enter();await gate;return writeFile(...args);};
 const s=new DesktopSession(process.execPath,['-e',imgWorker],{steps:100,sessionMs:5000,requestMs:1000},dir,'test',slowWrite);
 try {
  const opening=s.execute({action:'open'});
  const interrupted=assert.rejects(opening,/Stopped/);
  await entered; // Worker replied, but the screenshot is still being persisted.
  await assert.rejects(s.execute({action:'click',x:1,y:1}),/busy/);
  await s.execute({action:'stop'});
  await assert.rejects(s.execute({action:'open'}),/busy/);
  release();await interrupted;
  await assert.rejects(s.execute({action:'screenshot'}),/open first/);
  assert.equal((await s.execute({action:'open'})).ok,true);
 } finally{release();s.stop();await rm(dir,{recursive:true,force:true});}
});

test('storage failure revokes input session instead of leaving an unreported action active',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'echo-failed-audit-'));
 const s=new DesktopSession(process.execPath,['-e',imgWorker],{steps:100,sessionMs:5000,requestMs:1000},dir,'test',async()=>{throw Error('disk full');});
 try {
  await assert.rejects(s.execute({action:'open'}),/disk full/);
  await assert.rejects(s.execute({action:'click',x:1,y:1}),/open first/);
  const records=(await readFile(join(dir,'desktop.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(records[0].ok,false);assert.equal(records[0].stopReason,'disk full');
 } finally{s.stop();await rm(dir,{recursive:true,force:true});}
});
test('windows worker release-only mode exits 0 quickly on Windows', () => {
 if (process.platform === 'win32') {
  execFileSync(
   'powershell.exe',
   ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'scripts/desktop/windows.ps1', '-ReleaseOnly'],
   { stdio: 'ignore', timeout: 10000 },
  );
  execFileSync(
   'powershell.exe',
   ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'scripts/desktop/windows.ps1'],
   { stdio: 'ignore', timeout: 10000, env: { ...process.env, ECHOFLOW_RELEASE_ONLY: '1' } },
  );
 }
});

test('desktop tool description advertises multi-monitor support on both Ubuntu and Windows', () => {
 let registered;
 registerDesktop({
  registerTool(name, config) {
   registered = { name, config };
  },
 });
 assert.equal(registered.name, 'desktop');
 assert.doesNotMatch(registered.config.description, /Windows remains primary-monitor only/i);
 assert.match(registered.config.description, /Both backends support list_monitors and select_monitor/i);
});
test('validates elements, marks, and click_mark schema rules', () => {
 for (const valid of [
  { action: 'elements' },
  { action: 'elements', window: 'EchoFlow', marks: true, monitor: 0 },
  { action: 'screenshot', marks: true },
  { action: 'screenshot', marks: false },
  { action: 'click_mark', mark: 1 },
 ]) {
  assert.equal(desktopSchema.safeParse(valid).success, true, JSON.stringify(valid));
 }
 for (const invalid of [
  { action: 'elements', window: '' },
  { action: 'elements', window: '   ' },
  { action: 'elements', window: 'x'.repeat(201) },
  { action: 'screenshot', window: 'EchoFlow' },
  { action: 'click', x: 1, y: 1, marks: true },
  { action: 'click_mark' },
  { action: 'click_mark', mark: 0 },
  { action: 'click_mark', mark: -2 },
  { action: 'click_mark', mark: 1.5 },
  { action: 'click', x: 1, y: 1, mark: 1 },
 ]) {
  assert.equal(desktopSchema.safeParse(invalid).success, false, JSON.stringify(invalid));
 }
});

test('fake worker handles elements, marks, and click_mark contract and propagates errors', async () => {
 const uiaWorker = `
  const r = require('readline').createInterface({ input: process.stdin });
  const png = Buffer.from('fake-png').toString('base64');
  let last = [];
  r.on('line', l => {
   const a = JSON.parse(l);
   if (a.action === 'open') return console.log(JSON.stringify({ ok: true, image: png }));
   if (a.action === 'elements') {
    last = [{ id: 1, name: 'Confirmar', controlType: 'Button', automationId: 'submit-btn', bounds: { x: 10, y: 20, width: 80, height: 30 }, center: { x: 50, y: 35 } }];
    return console.log(JSON.stringify({ ok: true, image: png, elements: last, elementsCount: last.length, marksDrawn: Boolean(a.marks), window: a.window ?? null }));
   }
   if (a.action === 'screenshot') {
    return console.log(JSON.stringify({ ok: true, image: png, marksDrawn: Boolean(a.marks) }));
   }
   if (a.action === 'click_mark') {
    const el = last.find(e => e.id === a.mark);
    if (!el) return console.log(JSON.stringify({ ok: false, error: 'Mark out of range' }));
    return console.log(JSON.stringify({ ok: true, image: png, clicked: el.center }));
   }
   console.log(JSON.stringify({ ok: true }));
  });
 `;
 const s = make({ steps: 20, sessionMs: 5000, requestMs: 1000 }, undefined, 'test', uiaWorker);
 try {
  await s.execute({ action: 'open' });
  const els = await s.execute({ action: 'elements', window: 'Fixture', marks: true });
  assert.equal(els.elements.length, 1);
  assert.equal(els.marksDrawn, true);
  assert.equal(els.window, 'Fixture');
  const shot = await s.execute({ action: 'screenshot', marks: true });
  assert.equal(shot.marksDrawn, true);
  const clicked = await s.execute({ action: 'click_mark', mark: 1 });
  assert.deepEqual(clicked.clicked, { x: 50, y: 35 });
  await assert.rejects(s.execute({ action: 'click_mark', mark: 99 }), /Mark out of range/);
  await assert.rejects(s.execute({ action: 'screenshot' }), /open first/);
 } finally {
  s.stop();
 }
});

test('desktop tool description documents elements, marks, and click_mark', () => {
 let registered;
 registerDesktop({
  registerTool(name, config) {
   registered = { name, config };
  },
 });
 assert.match(registered.config.description, /elements/i);
 assert.match(registered.config.description, /marks: true/i);
 assert.match(registered.config.description, /click_mark/i);
 assert.match(registered.config.description, /action="steps"/i);
});

test('validates action="steps" schema rules', () => {
 assert.equal(desktopSchema.safeParse({
  action: 'steps',
  steps: [
   { action: 'click', x: 10, y: 20 },
   { action: 'type', text: 'roblox' },
   { action: 'key', keys: ['Enter'] },
  ],
 }).success, true);

 for (const invalid of [
  { action: 'steps', steps: [] },
  { action: 'steps', steps: Array.from({ length: 6 }, () => ({ action: 'wait', ms: 10 })) },
  { action: 'steps', steps: [{ action: 'click', x: 1, y: 1 }, { action: 'click_mark', mark: 1 }] },
  { action: 'steps', steps: [{ action: 'click', x: 1, y: 1, monitor: 0 }, { action: 'click', x: 2, y: 2, monitor: 1 }] },
  { action: 'steps', steps: [{ action: 'wait', ms: 2500 }, { action: 'wait', ms: 2000 }] },
 ]) {
  assert.equal(desktopSchema.safeParse(invalid).success, false, JSON.stringify(invalid));
 }
});

test('steps executes intermediate actions with capture:false, writes audit per step, and preserves session on expectation_failed', async () => {
 const dir = await mkdtemp(join(tmpdir(), 'echoflow-steps-'));
 const batchWorker = `
  const r = require('readline').createInterface({ input: process.stdin });
  const png = Buffer.from('fake-png-batch').toString('base64');
  const seen = [];
  r.on('line', l => {
   const a = JSON.parse(l);
   if (a.action === 'stop') { console.log(JSON.stringify({ ok: true, stopped: true })); return setTimeout(() => process.exit(0), 60); }
   seen.push({ action: a.action, capture: a.capture, expect: a.expect ?? null });
   if (a.expect && a.expect.kind === 'window_title_contains' && a.expect.text === 'FAIL') {
    return console.log(JSON.stringify({ ok: true, status: 'expectation_failed', error: 'Title mismatch', image: png }));
   }
   if (a.capture === false) {
    return console.log(JSON.stringify({ ok: true, captured: false, monitor: 0 }));
   }
   console.log(JSON.stringify({ ok: true, image: png, seen }));
  });
 `;
 const s = make({ steps: 10, sessionMs: 5000, requestMs: 1000 }, dir, 'test', batchWorker);
 try {
  await s.execute({ action: 'open' });
  const res = await s.execute({
   action: 'steps',
   steps: [
    { action: 'click', x: 10, y: 20 },
    { action: 'type', text: 'roblox' },
    { action: 'key', keys: ['Enter'] },
   ],
  });
  assert.equal(res.attempted, 3);
  assert.equal(res.completed, 3);
  assert.equal(res.seen.filter(x => x.action !== 'open').map(x => x.capture).join(','), 'false,false,true');

  // Expect failure on step 1 aborts step 2 AND keeps session alive for subsequent screenshot.
  const aborted = await s.execute({
   action: 'steps',
   steps: [
    { action: 'click', x: 30, y: 40, expect: { kind: 'window_title_contains', text: 'FAIL' } },
    { action: 'type', text: 'SHOULD_NOT_RUN' },
   ],
  });
  assert.equal(aborted.status, 'expectation_failed');
  assert.equal(aborted.attempted, 1);
  assert.equal(aborted.completed, 0);
  assert.equal(aborted.abortedAt, 0);

  const afterFail = await s.execute({ action: 'screenshot' });
  assert.equal(afterFail.seen.some(x => x.action === 'type' && x.capture === false && aborted.abortedAt === 0 && afterFail.seen.at(-1).action === 'screenshot'), true);
  assert.equal(afterFail.seen.filter(x => x.action === 'type').length, 1);

  // Observational stop waits for delayed worker exit.
  const stopRes = await s.execute({ action: 'stop' });
  assert.equal(stopRes.stopped, true);
  assert.ok(stopRes.durationMs >= 40, `expected stop to await worker exit, got ${stopRes.durationMs}ms`);

  const lines = (await readFile(join(dir, 'desktop.jsonl'), 'utf8')).trim().split('\n').map(l => JSON.parse(l));
  const batchEntries = lines.filter(l => l.batchId);
  assert.equal(batchEntries.length, 4);
  assert.equal(batchEntries[0].captured, false);
  assert.equal(batchEntries[0].after, null);
  assert.equal(batchEntries[2].captured, true);
  assert.ok(batchEntries[2].after);
 } finally {
  await s.stop();
  await rm(dir, { recursive: true, force: true });
 }
});

test('steps rejects budget overflow before injecting any input', async () => {
 const s = make({ steps: 2, sessionMs: 5000, requestMs: 1000 }, undefined, 'test', worker);
 try {
  await s.execute({ action: 'open' });
  await assert.rejects(
   s.execute({ action: 'steps', steps: [{ action: 'click', x: 1, y: 1 }, { action: 'type', text: 'x' }] }),
   /Desktop action limit reached/,
  );
 } finally {
  await s.stop();
 }
});

test('validates continuous game controls, watch_roi, crop, and grid schema rules', () => {
 for (const valid of [
  { action: 'move_relative', dx: 12, dy: -8 },
  { action: 'key_down', keys: ['Space'] },
  { action: 'key_up', keys: ['w'] },
  { action: 'mouse_down', button: 'left' },
  { action: 'mouse_up', button: 'right' },
  { action: 'screenshot', crop: { x: 10, y: 20, width: 320, height: 320 }, grid: true },
  { action: 'watch_roi', roi: { x: 0, y: 0, width: 200, height: 200 }, timeoutMs: 500, minChangedPct: 5, holdKeys: ['w'] },
 ]) {
  assert.equal(desktopSchema.safeParse(valid).success, true, JSON.stringify(valid));
 }
 for (const invalid of [
  { action: 'move_relative', dx: 5 },
  { action: 'key_down', keys: ['Control', 'a'] },
  { action: 'mouse_down' },
  { action: 'click', x: 10, y: 10, crop: { x: 0, y: 0, width: 10, height: 10 } },
  { action: 'click', x: 10, y: 10, timeoutMs: 500 },
 ]) {
  assert.equal(desktopSchema.safeParse(invalid).success, false, JSON.stringify(invalid));
 }
});
