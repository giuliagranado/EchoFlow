import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DesktopSession, desktopSchema, registerDesktop, targetActSchema } from '../dist/desktop.js';
import { PROFILES, resolveProfile } from '../dist/profiles.js';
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
test('a new server process reusing the audit folder never overwrites earlier screenshots', async () => {
 const dir = await mkdtemp(join(tmpdir(), 'echoflow-audit-reuse-'));
 const limits = { steps: 10, sessionMs: 5000, requestMs: 1000 };
 const first = make(limits, dir, 'first', imgWorker);
 const second = make(limits, dir, 'second', imgWorker);
 try {
  assert.equal((await first.execute({ action: 'open' })).screenshot, '001-open.png');
  await first.execute({ action: 'stop' });
  await writeFile(join(dir, '001-open.png'), 'first session');
  await writeFile(join(dir, '900-notes.txt'), 'not a screenshot');
  assert.equal((await second.execute({ action: 'open' })).screenshot, '002-open.png');
  assert.equal((await second.execute({ action: 'click', x: 1, y: 2 })).screenshot, '003-click.png');
  assert.equal(await readFile(join(dir, '001-open.png'), 'utf8'), 'first session');
  const lines = (await readFile(join(dir, 'desktop.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  const shots = lines.filter(l => ['open', 'click'].includes(l.action)).map(l => l.after);
  assert.deepEqual(shots, ['001-open.png', '002-open.png', '003-click.png']);
 } finally { first.stop(); second.stop(); await rm(dir, { recursive: true, force: true }); }
});
test('two sessions using the same audit folder at once never overwrite each other', async () => {
 const dir = await mkdtemp(join(tmpdir(), 'echoflow-audit-shared-'));
 const limits = { steps: 20, sessionMs: 5000, requestMs: 1000 };
 const a = make(limits, dir, 'a', imgWorker);
 const b = make(limits, dir, 'b', imgWorker);
 try {
  const names = [];
  for (const s of [a, b]) names.push((await s.execute({ action: 'open' })).screenshot);
  for (let i = 0; i < 3; i++) {
   const both = await Promise.all([a, b].map(s => s.execute({ action: 'screenshot' })));
   names.push(...both.map(r => r.screenshot));
  }
  assert.equal(new Set(names).size, 8, names.join(' '));
  for (const name of names) await access(join(dir, name));
  const lines = (await readFile(join(dir, 'desktop.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(lines.map(l => l.after).sort(), [...names].sort());
 } finally { a.stop(); b.stop(); await rm(dir, { recursive: true, force: true }); }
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
 await access('scripts/desktop/overlay.ps1');
 await access('test/windows-desktop.ps1');
 if (process.platform === 'win32') {
  const psCmd = "$e=$null; [void][System.Management.Automation.Language.Parser]::ParseFile('scripts/desktop/windows.ps1',[ref]$null,[ref]$e); if($e.Count){throw ($e -join '; ')}";
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], { stdio: 'pipe' });
  const overlayCmd = "$e=$null; [void][System.Management.Automation.Language.Parser]::ParseFile('scripts/desktop/overlay.ps1',[ref]$null,[ref]$e); if($e.Count){throw ($e -join '; ')}";
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', overlayCmd], { stdio: 'pipe' });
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

const echoWorker = `const r=require('readline').createInterface({input:process.stdin});const png=Buffer.from('fake-png').toString('base64');r.on('line',l=>{const a=JSON.parse(l);const base={ok:true,got:a};if(a.action==='wait_until'&&a.text==='never')return console.log(JSON.stringify({...base,status:'timeout',matched:false}));console.log(JSON.stringify(a.capture===false?{...base,captured:false}:{...base,image:png}));});`;

test('wave1 schema: maxWidth/scale/includeImage, key repeat, type clearFirst and wait_until validation', () => {
  const ok = [
    { action: 'screenshot', maxWidth: 1280 }, { action: 'screenshot', scale: 0.5 }, { action: 'elements', includeImage: false },
    { action: 'key', keys: ['Down'], repeat: 50 }, { action: 'type', text: 'x', clearFirst: true },
    { action: 'wait_until', condition: 'screen_stable' }, { action: 'wait_until', condition: 'screen_changed', minChangedPct: 3, timeoutMs: 200 },
    { action: 'wait_until', condition: 'window_title_contains', text: 'Notepad', timeoutMs: 30000 },
    { action: 'wait_until', condition: 'element_appears', text: 'OK', window: 'Dialog' },
    { action: 'wait_until', condition: 'region_changed', roi: { x: 10, y: 20, width: 100, height: 80 }, minChangedPct: 2 },
    { action: 'wait_until', condition: 'region_stable', roi: { x: 0, y: 0, width: 64, height: 64 }, stableMs: 300 },
    { action: 'key', keys: ['d'], until: { condition: 'screen_changed', mode: 'hold', maxMs: 15000, checkEveryMs: 50 } },
    { action: 'key', keys: ['d', 'w'], until: { condition: 'region_changed', roi: { x: 50, y: 60, width: 120, height: 90 }, mode: 'pulse', pulseMs: 100, maxMs: 8000 } },
    { action: 'key', keys: ['Right'], until: { condition: 'element_appears', text: 'Next', window: 'Game' } },
    { action: 'steps', steps: [{ action: 'click', x: 1, y: 1 }, { action: 'wait_until', condition: 'screen_stable', timeoutMs: 5000 }, { action: 'key', keys: ['Tab'], repeat: 3 }] },
    { action: 'steps', steps: [{ action: 'key', keys: ['d'], until: { condition: 'screen_changed', maxMs: 12000 } }, { action: 'wait_until', condition: 'screen_stable', timeoutMs: 15000 }] },
  ];
  for (const a of ok) assert.equal(desktopSchema.safeParse(a).success, true, JSON.stringify(a));
  const bad = [
    { action: 'screenshot', maxWidth: 100 }, { action: 'screenshot', maxWidth: 4000 }, { action: 'screenshot', scale: 0 }, { action: 'screenshot', scale: 1.5 },
    { action: 'key', keys: ['a'], repeat: 51 }, { action: 'click', x: 1, y: 1, repeat: 2 }, { action: 'key', keys: ['a'], clearFirst: true },
    { action: 'key', keys: ['d'], repeat: 2, until: { condition: 'screen_changed' } },
    { action: 'key', keys: ['d'], holdMs: 500, until: { condition: 'screen_changed' } },
    { action: 'click', x: 1, y: 1, until: { condition: 'screen_changed' } },
    { action: 'key', keys: ['d'], until: { condition: 'region_changed' } },
    { action: 'key', keys: ['d'], until: { condition: 'screen_changed', roi: { x: 0, y: 0, width: 20, height: 20 } } },
    { action: 'key', keys: ['d'], until: { condition: 'screen_changed', maxMs: 15001 } },
    { action: 'key', keys: ['d'], until: { condition: 'screen_stable', minChangedPct: 2 } },
    { action: 'wait_until', condition: 'region_changed' },
    { action: 'wait_until', condition: 'screen_changed', roi: { x: 0, y: 0, width: 20, height: 20 } },
    { action: 'click', x: 1, y: 1, roi: { x: 0, y: 0, width: 20, height: 20 } },
    { action: 'wait_until' }, { action: 'wait_until', condition: 'window_title_contains' }, { action: 'wait_until', condition: 'screen_stable', timeoutMs: 100 },
    { action: 'wait_until', condition: 'screen_stable', timeoutMs: 30001 }, { action: 'wait_until', condition: 'screen_stable', minChangedPct: 2 },
    { action: 'wait', condition: 'screen_stable' }, { action: 'click', x: 1, y: 1, timeoutMs: 500 },
    { action: 'steps', steps: [{ action: 'wait_until', condition: 'screen_stable', timeoutMs: 20000 }, { action: 'wait_until', condition: 'screen_stable', timeoutMs: 20000 }] },
    { action: 'steps', steps: [{ action: 'key', keys: ['d'], until: { condition: 'screen_changed', maxMs: 15000 } }, { action: 'key', keys: ['d'], until: { condition: 'screen_changed', maxMs: 15000 } }, { action: 'wait_until', condition: 'screen_stable', timeoutMs: 5000 }] },
  ];
  for (const a of bad) assert.equal(desktopSchema.safeParse(a).success, false, JSON.stringify(a));
});

test('wave1 payloads: includeImage:false skips capture, env maxWidth=balanced, wait_until timeout keeps session', async () => {
  const prev = process.env.ECHOFLOW_CAPTURE_MAX_WIDTH;
  process.env.ECHOFLOW_CAPTURE_MAX_WIDTH = 'balanced';
  const s = make(undefined, undefined, 'test-harness', echoWorker);
  try {
    const opened = await s.execute({ action: 'open' });
    assert.equal(opened.got.maxWidth, 1280);
    const el = await s.execute({ action: 'elements', includeImage: false });
    assert.equal(el.got.capture, false);
    assert.equal(el.captured, false);
    assert.equal(el.image, undefined);
    const shot = await s.execute({ action: 'screenshot', maxWidth: 640, scale: 0.9 });
    assert.deepEqual([shot.got.maxWidth, shot.got.scale, shot.captured], [640, 0.9, true]);
    const timedOut = await s.execute({ action: 'wait_until', condition: 'window_title_contains', text: 'never', timeoutMs: 200 });
    assert.deepEqual([timedOut.ok, timedOut.status, timedOut.matched], [true, 'timeout', false]);
    const batch = await s.execute({ action: 'steps', steps: [
      { action: 'key', keys: ['Down'], repeat: 2 },
      { action: 'wait_until', condition: 'window_title_contains', text: 'never', timeoutMs: 200 },
      { action: 'type', text: 'never-sent', clearFirst: true },
    ] });
    assert.deepEqual([batch.ok, batch.status, batch.abortedAt, batch.attempted, batch.completed], [true, 'timeout', 1, 2, 1]);
    assert.equal(typeof batch.image, 'string', 'domain failure fetches a fresh frame');
    const noImg = await s.execute({ action: 'steps', includeImage: false, steps: [{ action: 'type', text: 'x', clearFirst: true }] });
    assert.deepEqual([noImg.got.capture, noImg.got.clearFirst, noImg.captured], [false, true, false]);
    assert.equal((await s.execute({ action: 'screenshot' })).ok, true, 'session still alive');
  } finally {
    if (prev === undefined) delete process.env.ECHOFLOW_CAPTURE_MAX_WIDTH; else process.env.ECHOFLOW_CAPTURE_MAX_WIDTH = prev;
    await s.stop();
  }
});

test('profiles: resolveProfile, ECHOFLOW_PROFILE capture defaults, precedence and eco image policy', async () => {
  assert.equal(resolveProfile(''), undefined);
  assert.equal(resolveProfile({}), undefined);
  assert.equal(resolveProfile('ECO').name, 'eco');
  assert.throws(() => resolveProfile('turbo'), /Unknown profile/);
  assert.deepEqual([PROFILES.eco.maxWidth, PROFILES.balanced.maxWidth, PROFILES.max.maxWidth], [1024, 1280, undefined]);
  assert.equal(PROFILES.balanced.agyEffort, 'low');
  assert.deepEqual([PROFILES.eco.imageBuffer, PROFILES.balanced.imageBuffer], [{ keep: 2, compactAt: 4 }, { keep: 4, compactAt: 6 }]);
  const normalized = desktopSchema.parse({ action: 'key', keys: ['Return', 'Esc', 'Ctrl', 'ArrowRight'] });
  assert.deepEqual(normalized.keys, ['Enter', 'Escape', 'Control', 'Right']);
  assert.equal(desktopSchema.safeParse({ action: 'key', keys: ['NotAKey'] }).success, false);
  const keys = ['ECHOFLOW_PROFILE', 'ECHOFLOW_CAPTURE_FORMAT', 'ECHOFLOW_CAPTURE_QUALITY', 'ECHOFLOW_CAPTURE_MAX_WIDTH'];
  const prev = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  const s = make(undefined, undefined, 'test-harness', echoWorker);
  try {
    const legacy = await s.execute({ action: 'open' });
    assert.deepEqual([legacy.got.format, legacy.got.maxWidth, legacy.got.capture], [undefined, undefined, undefined], 'unset profile keeps native PNG');
    process.env.ECHOFLOW_PROFILE = 'balanced';
    const bal = await s.execute({ action: 'click', x: 1, y: 1 });
    assert.deepEqual([bal.got.format, bal.got.quality, bal.got.maxWidth, bal.got.capture], ['jpeg', 75, 1280, undefined]);
    process.env.ECHOFLOW_PROFILE = 'max';
    const max = await s.execute({ action: 'screenshot', crop: { x: 10, y: 10, width: 64, height: 64 } });
    assert.deepEqual([max.got.format, max.got.maxWidth, max.got.crop], ['png', undefined, { x: 10, y: 10, width: 64, height: 64 }]);
    process.env.ECHOFLOW_PROFILE = 'eco';
    const eco = await s.execute({ action: 'click', x: 1, y: 1 });
    assert.deepEqual([eco.got.format, eco.got.quality, eco.got.maxWidth, eco.got.capture, eco.captured], ['jpeg', 68, 1024, false, false]);
    const ecoShot = await s.execute({ action: 'screenshot' });
    assert.equal(ecoShot.got.capture, undefined, 'explicit screenshot still captures in eco');
    const ecoAsk = await s.execute({ action: 'click', x: 1, y: 1, includeImage: true, format: 'png', maxWidth: 800 });
    assert.deepEqual([ecoAsk.got.capture, ecoAsk.got.format, ecoAsk.got.maxWidth], [undefined, 'png', 800], 'per-call options win');
    process.env.ECHOFLOW_CAPTURE_FORMAT = 'png';
    process.env.ECHOFLOW_CAPTURE_MAX_WIDTH = '1600';
    const envWins = await s.execute({ action: 'screenshot' });
    assert.deepEqual([envWins.got.format, envWins.got.maxWidth], ['png', 1600], 'explicit capture env beats profile');
  } finally {
    for (const k of keys) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; }
    await s.stop();
  }
});

test('crop schema: screenshot-only, no marks/includeImage:false, bounded size', () => {
  assert.equal(desktopSchema.safeParse({ action: 'screenshot', crop: { x: 0, y: 0, width: 32, height: 32 } }).success, true);
  assert.equal(desktopSchema.safeParse({ action: 'click', x: 1, y: 1, crop: { x: 0, y: 0, width: 32, height: 32 } }).success, false);
  assert.equal(desktopSchema.safeParse({ action: 'screenshot', marks: true, crop: { x: 0, y: 0, width: 32, height: 32 } }).success, false);
  assert.equal(desktopSchema.safeParse({ action: 'screenshot', includeImage: false, crop: { x: 0, y: 0, width: 32, height: 32 } }).success, false);
  assert.equal(desktopSchema.safeParse({ action: 'screenshot', crop: { x: 0, y: 0, width: 2, height: 32 } }).success, false);
  assert.equal(desktopSchema.safeParse({ action: 'screenshot', crop: { x: 0, y: 0, width: 32, height: 32, z: 1 } }).success, false);
});

test('target_act is registered only with ECHOFLOW_EXECUTOR=1 and validates its input', () => {
  const prev = process.env.ECHOFLOW_EXECUTOR;
  const names = () => { const n = []; const close = registerDesktop({ registerTool: name => n.push(name) }); close(); return n; };
  try {
    delete process.env.ECHOFLOW_EXECUTOR;
    assert.deepEqual(names(), ['desktop']);
    process.env.ECHOFLOW_EXECUTOR = '1';
    assert.deepEqual(names().sort(), ['desktop', 'target_act']);
  } finally {
    if (prev === undefined) delete process.env.ECHOFLOW_EXECUTOR; else process.env.ECHOFLOW_EXECUTOR = prev;
  }
  assert.equal(targetActSchema.safeParse({ instruction: 'clique em "OK"' }).success, true);
  assert.equal(targetActSchema.safeParse({ instruction: 'campo "Nome"', op: 'fill' }).success, false);
  assert.equal(targetActSchema.safeParse({ instruction: 'x', op: 'click', clearFirst: true }).success, false);
  assert.equal(targetActSchema.safeParse({ instruction: 'x', op: 'drag' }).success, false);
});

test('desktop perception tracks noOpStreak/stalled and writes working-memory.md', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-wm-'));
  const auditDir = join(dir, 'desktop');
  const s = new DesktopSession(
    process.execPath,
    ['-e', echoWorker],
    { steps: 20, sessionMs: 5000, requestMs: 1000 },
    auditDir,
    'test',
    async () => {},
  );
  try {
    await s.execute({ action: 'open' });
    const noteRes = await s.execute({ action: 'note', note: 'Fireboy morre na água azul' });
    assert.equal(noteRes.noted, true);
    const k1 = await s.execute({ action: 'key', keys: ['d'], holdMs: 500 });
    assert.equal(k1.perception.stalled, false);
    const k2 = await s.execute({ action: 'key', keys: ['d'], holdMs: 500 });
    assert.equal(k2.perception.noOpStreak, 2);
    assert.equal(k2.perception.stalled, true);
    assert.equal(k2.perception.keySignature, 'd');
    assert.match(k2.warning, /sem progresso visual/);
    assert.match(k2.warning, /auto-obstrução/);
    const wm = await readFile(join(dir, 'working-memory.md'), 'utf8');
    assert.match(wm, /Fireboy morre na água azul/);
    assert.match(wm, /calibração/);
    assert.match(wm, /estagnação/);
  } finally {
    await s.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test('desktop perception detects bounce-back oscillation via netChangedPct', async () => {
  const oscWorker = `
    let step = 0;
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', chunk => {
      for (const line of chunk.split('\\n').filter(Boolean)) {
        const req = JSON.parse(line);
        if (req.action === 'open') {
          process.stdout.write(JSON.stringify({ ok: true, image: Buffer.from('A').toString('base64'), changedPct: 0 }) + '\\n');
        } else {
          step++;
          // Simula bate-e-volta: changedPct alto passo-a-passo, mas netChangedPct=0 contra N-2
          process.stdout.write(JSON.stringify({
            ok: true,
            image: Buffer.from('B' + step).toString('base64'),
            changedPct: 3.5,
            netChangedPct: 0.1,
          }) + '\\n');
        }
      }
    });
  `;
  const s = new DesktopSession(
    process.execPath,
    ['-e', oscWorker],
    { steps: 10, sessionMs: 5000, requestMs: 1000 },
    undefined,
    'test',
    async () => {},
  );
  try {
    await s.execute({ action: 'open' });
    const k1 = await s.execute({ action: 'key', keys: ['w', 'd'], holdMs: 300 });
    assert.equal(k1.perception.oscillating, true);
    assert.equal(k1.perception.stalled, false);
    const k2 = await s.execute({ action: 'key', keys: ['w', 'd'], holdMs: 300 });
    assert.equal(k2.perception.stalled, true);
    assert.equal(k2.perception.keySignature, 'd+w');
    assert.match(k2.warning, /bate-e-volta/);
  } finally {
    await s.stop();
  }
});

test('desktop forwards human-like mouse glideMs by profile/env/override', async () => {
  const seen = [];
  const captureWorker = `
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', chunk => {
      for (const line of chunk.split('\\n').filter(Boolean)) {
        const req = JSON.parse(line);
        process.stdout.write(JSON.stringify({ ok: true, req }) + '\\n');
      }
    });
  `;
  const s = new DesktopSession(
    process.execPath,
    ['-e', captureWorker],
    { steps: 10, sessionMs: 5000, requestMs: 1000 },
    undefined,
    'test',
    async () => {},
    { ECHOFLOW_PROFILE: 'balanced' },
  );
  try {
    await s.execute({ action: 'open' });
    const r1 = await s.execute({ action: 'move', x: 100, y: 120 });
    seen.push(r1.req);
    assert.equal(r1.req.glideMs, 320);

    const r2 = await s.execute({ action: 'drag', x: 100, y: 120, toX: 400, toY: 300, smooth: false });
    assert.equal(r2.req.glideMs, 0);

    const r3 = await s.execute({ action: 'click', x: 50, y: 60, glideMs: 500 });
    assert.equal(r3.req.glideMs, 500);

    const r4 = await s.execute({ action: 'key', keys: ['a'] });
    assert.equal(r4.req.glideMs, undefined);
  } finally {
    await s.stop();
  }

});

test('Linux portal computes a bounded mouse glide', { skip: process.platform !== 'linux' }, async () => {
  const { execFileSync } = await import('node:child_process');
  const pyOut = execFileSync('python3', [
    '-c',
    `
import importlib.util, json
spec = importlib.util.spec_from_file_location('portal', 'scripts/desktop/portal.py')
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
pts, dur = mod.plan_glide_points(10, 20, 810, 620, 360, 0.0, 0.0, 1279.0, 719.0)
assert len(pts) >= 5 and dur > 0
assert pts[-1] == (810.0, 620.0)
assert all(0.0 <= x <= 1279.0 and 0.0 <= y <= 719.0 for x, y in pts)
pts_zero, dur_zero = mod.plan_glide_points(10, 20, 810, 620, 0)
assert pts_zero == [(810.0, 620.0)] and dur_zero == 0
print(json.dumps({"count": len(pts), "dur": dur}))
`,
  ], { encoding: 'utf8' });
  const parsed = JSON.parse(pyOut.trim());
  assert.ok(parsed.count >= 5 && parsed.dur > 0);
});
