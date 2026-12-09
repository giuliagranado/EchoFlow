import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createAppServer } from '../app/server.mjs';
import { runVisionJsonTurn } from '../app/ai-helper.mjs';
import { createScreenRecorder } from '../app/screen-recorder.mjs';
import {
  MAX_VIDEO_UPLOAD_BYTES,
  SUPPORTED_VIDEO_EXTS,
  analyzeVideoFile,
  analyzeVideoWorkflow,
  buildAdaptiveExecutionPrompt,
  extractVideoMedia,
  isSupportedVideoFilename,
  sanitizeVideoFilename,
  videoMimeTypeForExt,
} from '../app/video-analyzer.mjs';
import { buildFreeformPrompt } from '../scripts/harness-run.mjs';

const execFileAsync = promisify(execFile);

function rawHttp({ port, path, method = 'GET', headers = {}, body = null }) {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = httpRequest({ hostname: '127.0.0.1', port, path, method, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        resolvePromise({
          statusCode: res.statusCode,
          headers: res.headers,
          buffer: buf,
          body: buf.toString('utf8'),
        });
      });
    });
    req.on('error', rejectPromise);
    if (body) req.write(body);
    req.end();
  });
}

async function waitUntil(fn, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await fn();
    if (v) return v;
    await new Promise(r => setTimeout(r, 30));
  }
  throw new Error('Timed out waiting for condition');
}

async function generateTestVideos(dir) {
  const pyCode = `
import os, sys, gi
gi.require_version('Gst', '1.0')
from gi.repository import Gst
Gst.init(None)

out_dir = sys.argv[1]
clips = [
    ('sample_av.mp4', f'videotestsrc num-buffers=25 pattern=ball ! video/x-raw,width=320,height=180,framerate=15/1 ! videoconvert ! video/x-raw,format=I420 ! x264enc tune=zerolatency speed-preset=ultrafast ! queue ! mux. audiotestsrc num-buffers=35 ! audioconvert ! audioresample ! avenc_aac ! aacparse ! queue ! mux. mp4mux name=mux ! filesink location={out_dir}/sample_av.mp4'),
    ('sample.webm', f'videotestsrc num-buffers=20 pattern=smpte ! video/x-raw,width=320,height=180,framerate=15/1 ! videoconvert ! video/x-raw,format=I420 ! vp8enc deadline=1 ! webmmux ! filesink location={out_dir}/sample.webm'),
    ('sample.mkv', f'videotestsrc num-buffers=20 pattern=pinwheel ! video/x-raw,width=320,height=180,framerate=15/1 ! videoconvert ! video/x-raw,format=I420 ! x264enc tune=zerolatency speed-preset=ultrafast ! matroskamux ! filesink location={out_dir}/sample.mkv'),
]
for fname, spec in clips:
    p = Gst.parse_launch(spec)
    p.set_state(Gst.State.PLAYING)
    msg = p.get_bus().timed_pop_filtered(8 * Gst.SECOND, Gst.MessageType.EOS | Gst.MessageType.ERROR)
    p.set_state(Gst.State.NULL)
    assert msg is not None and msg.type == Gst.MessageType.EOS, f'Failed building {fname}'
print('OK')
`;
  await execFileAsync('/usr/bin/python3', ['-B', '-c', pyCode, dir], { timeout: 20_000 });
}

test('video-analyzer validates all popular video formats, MIME types, and rejects unsupported extensions', () => {
  const expectedExts = [
    '.mp4', '.m4v', '.mov', '.webm', '.mkv', '.avi', '.wmv',
    '.flv', '.mpeg', '.mpg', '.ogv', '.ts', '.mts', '.m2ts', '.3gp', '.3g2',
  ];
  for (const ext of expectedExts) {
    assert.ok(SUPPORTED_VIDEO_EXTS.includes(ext), `Missing ${ext}`);
    assert.equal(isSupportedVideoFilename(`gravacao${ext}`), true);
    assert.equal(isSupportedVideoFilename(`VIDEO${ext.toUpperCase()}`), true);
    assert.equal(sanitizeVideoFilename(`C:\\Videos\\minha-tarefa${ext}`), `minha-tarefa${ext}`);
    assert.notEqual(videoMimeTypeForExt(ext), 'application/octet-stream');
  }

  assert.equal(isSupportedVideoFilename('roteiro.md'), false);
  assert.throws(() => sanitizeVideoFilename('documento.pdf'), err => err.statusCode === 400);
  assert.throws(() => sanitizeVideoFilename('..'), err => err.statusCode === 400);
  assert.equal(MAX_VIDEO_UPLOAD_BYTES, 250 * 1024 * 1024);
});

test('GStreamer extractVideoMedia decodes real .mp4, .webm and .mkv clips and generates storyboard + audio WAV; rejects corrupt bytes', { skip: process.platform !== 'linux' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-video-decode-'));
  try {
    await generateTestVideos(dir);

    for (const [fname, expectAudio] of [
      ['sample_av.mp4', true],
      ['sample.webm', false],
      ['sample.mkv', false],
    ]) {
      const assetsDir = join(dir, `${fname}.assets`);
      const media = await extractVideoMedia({
        videoPath: join(dir, fname),
        assetsDir,
        maxKeyframes: 6,
      });
      assert.equal(media.extractor, 'gstreamer');
      assert.equal(media.width, 320);
      assert.equal(media.height, 180);
      assert.ok(media.keyframes.length >= 1, `Expected keyframes for ${fname}`);
      assert.equal(media.hasAudio, expectAudio, `Audio flag mismatch for ${fname}`);
      assert.equal(media.storyboardFilename, 'storyboard.jpg');
      assert.ok(existsSync(join(assetsDir, 'storyboard.jpg')));
      assert.ok(existsSync(join(assetsDir, media.keyframes[0].filename)));
      if (expectAudio) {
        assert.ok(media.audioWavPath && existsSync(media.audioWavPath));
      }
    }

    const corruptPath = join(dir, 'corrupt.mp4');
    await writeFile(corruptPath, Buffer.from('not a real mp4 stream'));
    await assert.rejects(
      () => extractVideoMedia({ videoPath: corruptPath, assetsDir: join(dir, 'corrupt.assets') }),
      err => err.statusCode === 422,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('native synthetic screen_recorder captures playable MP4 via EOS finalization and decodes cleanly', { skip: process.platform !== 'linux' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-rec-native-'));
  const recorder = createScreenRecorder({
    dataDir: dir,
    env: { ...process.env, ECHOFLOW_RECORDER_TEST_SYNTHETIC: '1', ECHOFLOW_NOTIFY: '0', ECHOFLOW_HEADLESS: '1' },
  });
  try {
    const caps = await recorder.probeCapabilities();
    assert.equal(caps.nativeAvailable, true);

    const started = await recorder.start({
      monitor: 0,
      audio: true,
      fps: 15,
      taskName: 'Demonstracao sintetica',
      synthetic: true,
    });
    assert.equal(started.recording, true);
    assert.equal(started.status, 'recording');

    await new Promise(r => setTimeout(r, 1200));
    const stopped = await recorder.stop();
    assert.equal(stopped.ok, true);
    assert.equal(stopped.event, 'stopped');
    assert.ok(stopped.sizeBytes > 1000, `Expected non-empty recording, got ${stopped.sizeBytes}`);
    assert.ok(existsSync(stopped.outputPath));

    const assetsDir = join(dir, 'decoded');
    const analysis = await analyzeVideoFile({
      videoPath: stopped.outputPath,
      originalFilename: 'gravacao.mp4',
      sizeBytes: stopped.sizeBytes,
      assetsDir,
      userGoal: 'Executar tarefa gravada de forma adaptativa',
      engine: '',
    });
    assert.equal(analysis.kind, 'video');
    assert.ok(analysis.video.keyframes.length >= 1);
    assert.ok(analysis.adaptiveSteps.length >= 1);
    assert.equal(analysis.analysis.source, 'heuristic');
    assert.match(analysis.text, /Regras de Adaptação/i);
  } finally {
    await recorder.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('server supports video upload, HTTP 206 Range streaming, REC start/stop auto-save, and adaptive replay execution without fixed coordinates', { skip: process.platform !== 'linux' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-video-server-'));
  const runsDir = join(dir, 'runs');
  const tasksDir = join(dir, 'tasks');
  const contextVideosDir = join(dir, 'context-videos');
  const recorderDataDir = join(dir, 'rec-data');
  await mkdir(runsDir, { recursive: true });
  await mkdir(tasksDir, { recursive: true });
  await mkdir(contextVideosDir, { recursive: true });
  await generateTestVideos(dir);

  const mp4Bytes = await readFile(join(dir, 'sample_av.mp4'));
  let fixedReplayCalls = 0;
  const adaptiveHarnessCalls = [];
  const visionTurnCalls = [];

  const recorder = createScreenRecorder({
    dataDir: recorderDataDir,
    env: { ...process.env, ECHOFLOW_RECORDER_TEST_SYNTHETIC: '1', ECHOFLOW_NOTIFY: '0', ECHOFLOW_HEADLESS: '1' },
  });

  // Ensure resolveHarnessBinary passes without real local CLI installation by providing a fake agy ACP host.
  class FakeAcpHost {
    constructor() {
      this.running = true;
    }
    async runTask(opts) {
      adaptiveHarnessCalls.push(opts);
      return {
        sessionId: 'acp-adaptive-1',
        modelId: 'gemini-test',
        stopReason: 'end_turn',
        eventsOutput: '{"type":"result","result":{"status":"SUCCESS","text":"Concluído adaptativamente"}}\n',
        acp: { sessionId: 'acp-adaptive-1' },
      };
    }
    cancelAll() {}
    async close() {}
  }

  const fakeBinDir = join(dir, 'fake-bin');
  await mkdir(fakeBinDir, { recursive: true });
  const fakeAgy = join(fakeBinDir, 'agy');
  await writeFile(fakeAgy, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

  const app = createAppServer({
    port: 0,
    runsDir,
    tasksDir,
    contextVideosDir,
    recorderDataDir,
    screenRecorder: recorder,
    skipAutoEnv: true,
    harnessEnv: {
      ECHOFLOW_AGY_BIN: fakeAgy,
      ECHOFLOW_FORCE_ACP: '1',
      ECHOFLOW_RECORDER_TEST_SYNTHETIC: '1',
      ECHOFLOW_NOTIFY: '0',
      ECHOFLOW_HEADLESS: '1',
    },
    AcpHostClass: FakeAcpHost,
    listMonitors: async () => ({ monitors: [{ id: 0, primary: true, width: 1440, height: 900 }], source: 'mock' }),
    onDesktopStop: async () => ({ ok: true, called: true }),
    preflight: async () => ({
      recommendedHarness: 'agy',
      harnesses: {
        agy: { available: true, needsLogin: false },
        codex: { available: false, needsLogin: false },
        claude: { available: false, needsLogin: false },
        openai: { available: false },
        anthropic: { available: false },
        local: { available: false },
      },
    }),
    replayTask: async () => {
      fixedReplayCalls++;
      return { ok: true, stepsExecuted: 1 };
    },
    runVisionTurn: async (req) => {
      visionTurnCalls.push(req);
      return {
        ok: true,
        engine: req.engine,
        model: 'vision-test',
        data: {
          title: 'Abrir planilha e consolidar vendas',
          goal: 'Abrir a planilha de vendas no computador atual e salvar o resumo.',
          criterion: 'Aba Resumo visível e arquivo salvo na tela atual.',
          summary: 'Demonstração visual adaptada com 2 etapas principais.',
          apps: ['LibreOffice Calc'],
          adaptationRules: [
            'Encontrar a janela e o menu pelo título visível, nunca por pixels fixos.',
          ],
          adaptiveSteps: [
            {
              kind: 'task',
              index: 1,
              timestampSec: 0,
              keyframeIndex: 1,
              intent: 'Abrir a janela principal do aplicativo',
              target: 'Ícone ou janela do LibreOffice Calc',
              adaptationHint: 'Usar a janela já aberta ou abrir pelo lançador se estiver fechada.',
              expectedOutcome: 'Planilha visível em foco.',
              altersContent: false,
            },
            {
              kind: 'task',
              index: 2,
              timestampSec: 1.2,
              keyframeIndex: 2,
              intent: 'Consolidar os valores e salvar',
              target: 'Menu Arquivo -> Salvar',
              adaptationHint: 'Usar atalho Ctrl+S se o botão estiver oculto.',
              expectedOutcome: 'Arquivo salvo sem erro.',
              altersContent: true,
            },
          ],
        },
      };
    },
    runHarnessGoal: async (opts) => {
      adaptiveHarnessCalls.push(opts);
      return {
        exitCode: 0,
        error: null,
        timedOut: false,
        acp: { sessionId: 'acp-adaptive-1' },
      };
    },
  });

  let uploadedId = null;
  try {
    await app.start();

    // 1. Upload video via /api/context-files
    const uploadRes = await rawHttp({
      port: app.port,
      path: `/api/context-files?filename=${encodeURIComponent('demonstracao.mp4')}&harness=agy&token=${app.token}`,
      method: 'POST',
      headers: {
        Host: `127.0.0.1:${app.port}`,
        'Content-Type': 'application/octet-stream',
        'X-EchoFlow-Filename': encodeURIComponent('demonstracao.mp4'),
      },
      body: mp4Bytes,
    });
    assert.equal(uploadRes.statusCode, 201, uploadRes.body);
    const uploaded = JSON.parse(uploadRes.body).file;
    uploadedId = uploaded.id;
    assert.ok(existsSync(join(contextVideosDir, uploadedId)));
    assert.equal(uploaded.kind, 'video');
    assert.equal(uploaded.suggestedTitle, 'Abrir planilha e consolidar vendas');
    assert.equal(uploaded.adaptiveSteps.length, 2);
    assert.ok(visionTurnCalls.length >= 1, 'Expected runVisionTurn to receive keyframe images');
    assert.ok(visionTurnCalls[0].imagePaths.length >= 1);

    // 2. Video byte Range 206 streaming + storyboard asset check
    const rangeRes = await rawHttp({
      port: app.port,
      path: `${uploaded.videoUrl}?token=${app.token}`,
      headers: {
        Host: `127.0.0.1:${app.port}`,
        Range: 'bytes=0-1023',
      },
    });
    assert.equal(rangeRes.statusCode, 206);
    assert.equal(rangeRes.headers['accept-ranges'], 'bytes');
    assert.equal(rangeRes.headers['content-range'], `bytes 0-1023/${mp4Bytes.length}`);
    assert.equal(rangeRes.buffer.length, 1024);

    if (uploaded.storyboardUrl) {
      const sbRes = await rawHttp({
        port: app.port,
        path: `${uploaded.storyboardUrl}?token=${app.token}`,
      });
      assert.equal(sbRes.statusCode, 200);
      assert.equal(sbRes.headers['content-type'], 'image/jpeg');
    }

    // 3. Save attached video directly as a reusable Adaptive Task
    const saveTaskRes = await rawHttp({
      port: app.port,
      path: `/api/context-files/${encodeURIComponent(uploaded.id)}/save-task?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Planilha por video' }),
    });
    assert.equal(saveTaskRes.statusCode, 201, saveTaskRes.body);
    const savedTask = JSON.parse(saveTaskRes.body);
    assert.equal(savedTask.task.kind, 'adaptive_video');
    assert.equal(savedTask.task.executionMode, 'adaptive');
    assert.equal(savedTask.preview.executionMode, 'adaptive');

    // Verify listed in /api/tasks + served via /api/tasks/:id/video Range 206
    const tasksRes = await rawHttp({ port: app.port, path: `/api/tasks?token=${app.token}` });
    const { tasks } = JSON.parse(tasksRes.body);
    const listed = tasks.find(t => t.id === savedTask.id);
    assert.ok(listed);
    assert.equal(listed.executionMode, 'adaptive');

    const taskVideoRes = await rawHttp({
      port: app.port,
      path: `${listed.videoUrl}?token=${app.token}`,
      headers: { Host: `127.0.0.1:${app.port}`, Range: 'bytes=0-511' },
    });
    assert.equal(taskVideoRes.statusCode, 206);
    assert.equal(taskVideoRes.buffer.length, 512);

    // 4. Adaptive Replay: must invoke AI harness (NEVER legacy fixed replayTask!) with adaptive instructions
    const replayRes = await rawHttp({
      port: app.port,
      path: `/api/tasks/${encodeURIComponent(savedTask.id)}/replay?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        confirmed: true,
        harness: 'agy',
        monitor: 0,
        profile: 'balanced',
        extraInstructions: 'Usar a planilha vendas_dezembro.csv da pasta Downloads atual.',
      }),
    });
    assert.equal(replayRes.statusCode, 202, replayRes.body);
    const replayRunId = JSON.parse(replayRes.body).run.id;
    await waitUntil(() => app.getRun(replayRunId)?.status === 'completed');

    assert.equal(fixedReplayCalls, 0, 'Adaptive video task must NOT use fixed replayTask');
    assert.equal(adaptiveHarnessCalls.length, 1);
    const call = adaptiveHarnessCalls[0];
    assert.match(call.goal, /vendas_dezembro\.csv/);
    assert.match(call.adaptedPrompt, /MODO ADAPTATIVO OBRIGATÓRIO/);
    assert.match(call.referenceContext, /Regras de Adaptação/);

    // Also confirm buildAdaptiveExecutionPrompt + buildFreeformPrompt embed reference cleanly
    const built = buildAdaptiveExecutionPrompt(savedTask.task, { extraInstructions: 'Teste' });
    const freeform = buildFreeformPrompt({
      harness: 'codex',
      mode: 'desktop',
      goal: built.goal,
      criterion: built.criterion,
      adaptedPrompt: built.adaptedPrompt,
      referenceContext: built.referenceContext,
      monitor: 0,
    });
    assert.match(freeform, /<reference_documents>/);
    assert.match(freeform, /NÃO usar coordenadas rígidas/i);

    // 5. Built-in REC endpoint: start -> status -> 409 guard on /api/runs -> stop & auto-save task
    const recStartRes = await rawHttp({
      port: app.port,
      path: `/api/recorder/start?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        monitor: 0,
        audio: true,
        taskName: 'Gravacao direta REC',
        extraGoal: 'Fechar janela auxiliar após concluir',
        autoSaveTask: true,
        harness: 'agy',
      }),
    });
    assert.equal(recStartRes.statusCode, 201, recStartRes.body);
    assert.equal(JSON.parse(recStartRes.body).recording.recording, true);

    const statusRes = await rawHttp({ port: app.port, path: `/api/recorder/status?token=${app.token}` });
    assert.equal(statusRes.statusCode, 200);
    assert.equal(JSON.parse(statusRes.body).recording, true);

    // Starting an agent run while recording must be blocked with 409 Conflict
    const conflictRun = await rawHttp({
      port: app.port,
      path: `/api/runs?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        goal: 'Teste conflito',
        criterion: 'Ok',
        criterionConfirmed: true,
        harness: 'agy',
        mode: 'desktop',
      }),
    });
    assert.equal(conflictRun.statusCode, 409);

    await new Promise(r => setTimeout(r, 1100));
    const recStopRes = await rawHttp({
      port: app.port,
      path: `/api/recorder/stop?token=${app.token}`,
      method: 'POST',
      headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(recStopRes.statusCode, 200, recStopRes.body);
    const recStopped = JSON.parse(recStopRes.body);
    assert.equal(recStopped.file.kind, 'video');
    assert.ok(recStopped.savedTask?.id);
    assert.equal(recStopped.preview.executionMode, 'adaptive');
    assert.ok(existsSync(join(tasksDir, `${recStopped.savedTask.id}.json`)));
    assert.ok(existsSync(join(tasksDir, `${recStopped.savedTask.id}.assets`, recStopped.preview.video.filename)));

    // 6. Delete removes both JSON and .assets folder; app.close cleans ephemeral context-videos
    const delRes = await rawHttp({
      port: app.port,
      path: `/api/tasks/${encodeURIComponent(savedTask.id)}?token=${app.token}`,
      method: 'DELETE',
      headers: { Host: `127.0.0.1:${app.port}` },
    });
    assert.equal(delRes.statusCode, 200);
    assert.equal(existsSync(join(tasksDir, `${savedTask.id}.json`)), false);
    assert.equal(existsSync(join(tasksDir, `${savedTask.id}.assets`)), false);
  } finally {
    await app.close();
    if (uploadedId) {
      assert.equal(existsSync(join(contextVideosDir, uploadedId)), false);
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test('runVisionJsonTurn sends multipart images for direct vision APIs and -i image args for codex', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'echoflow-vision-unit-'));
  try {
    const imgPath = join(dir, 'frame.png');
    await writeFile(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

    let capturedBody = null;
    const openaiRes = await runVisionJsonTurn({
      engine: 'openai',
      system: 'sys',
      prompt: 'descreva',
      imagePaths: [imgPath],
      env: { ...process.env, OPENAI_API_KEY: 'test-key' },
      fetchImpl: async (_url, init) => {
        capturedBody = JSON.parse(init.body);
        return {
          ok: true,
          json: async () => ({
            choices: [{ message: { content: '{"title":"Ok","adaptiveSteps":[{"index":1,"intent":"Teste"}]}' } }],
          }),
        };
      },
    });
    assert.equal(openaiRes.usedVision, true);
    assert.equal(openaiRes.data.title, 'Ok');
    const userContent = capturedBody.messages.find(m => m.role === 'user').content;
    assert.equal(userContent.some(c => c.type === 'image_url' && c.image_url.url.startsWith('data:image/png;base64,')), true);

    const fakeCodex = join(dir, 'fake-codex.mjs');
    const argsOut = join(dir, 'codex-args.json');
    await writeFile(
      fakeCodex,
      `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(argsOut)}, JSON.stringify(process.argv.slice(2)));
console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '{"title":"CodexOk","adaptiveSteps":[{"index":1,"intent":"Clicar"}]}' } }));
`,
      { mode: 0o755 },
    );
    const codexRes = await runVisionJsonTurn({
      engine: 'codex',
      system: 'sys',
      prompt: 'descreva',
      imagePaths: [imgPath],
      env: { ...process.env, ECHOFLOW_CODEX_BIN: fakeCodex },
    });
    assert.equal(codexRes.usedVision, true);
    assert.equal(codexRes.data.title, 'CodexOk');
    const argv = JSON.parse(await readFile(argsOut, 'utf8'));
    const iIdx = argv.indexOf('-i');
    assert.ok(iIdx >= 0 && argv[iIdx + 1] === imgPath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('REC excludes recorder controls and does not invent steps from unclassified frames', async () => {
  const options = {
    filename: 'demo.mp4',
    recorded: true,
    media: { keyframes: [{ filename: 'frame.jpg', timestampSec: 0 }] },
    assetsDir: tmpdir(),
  };
  const result = await analyzeVideoWorkflow({
    ...options,
    engine: 'local',
    runVisionTurnFn: async ({ system }) => {
      assert.match(system, /kind="recorder"/);
      return { data: { adaptiveSteps: [
        { kind: 'recorder', intent: 'Configurar microfone' },
        { kind: 'task', intent: 'Iniciar a gravação', target: 'Gravar tela (REC)' },
        { kind: 'task', intent: 'Abrir planilha', target: 'LibreOffice Calc' },
      ] } };
    },
  });
  assert.deepEqual(result.adaptiveSteps.map(({ index, intent }) => [index, intent]), [[1, 'Abrir planilha']]);
  assert.deepEqual((await analyzeVideoWorkflow(options)).adaptiveSteps, []);
});
