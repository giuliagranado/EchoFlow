import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { runVisionJsonTurn } from './ai-helper.mjs';
import { neutralizeBoundaryTags } from './document-parser.mjs';
import { slugify } from '../scripts/task.mjs';

const execFileAsync = promisify(execFile);
const DEFAULT_REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const DEFAULT_VIDEO_HELPER = resolve(DEFAULT_REPO_ROOT, 'scripts', 'desktop', 'video_helper.py');

export const SUPPORTED_VIDEO_EXTS = [
  '.mp4', '.m4v', '.mov', '.webm', '.mkv', '.avi', '.wmv',
  '.flv', '.mpeg', '.mpg', '.ogv', '.ts', '.mts', '.m2ts', '.3gp', '.3g2',
];

export const VIDEO_MIME_TYPES = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.wmv': 'video/x-ms-wmv',
  '.flv': 'video/x-flv',
  '.mpeg': 'video/mpeg',
  '.mpg': 'video/mpeg',
  '.ogv': 'video/ogg',
  '.ts': 'video/mp2t',
  '.mts': 'video/mp2t',
  '.m2ts': 'video/mp2t',
  '.3gp': 'video/3gpp',
  '.3g2': 'video/3gpp2',
};

export const MAX_VIDEO_UPLOAD_BYTES = 250 * 1024 * 1024;
export const MAX_ADAPTIVE_PLAYBOOK_CHARS = 32_000;

function makeError(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

export function videoMimeTypeForExt(ext) {
  return VIDEO_MIME_TYPES[String(ext ?? '').toLowerCase()] || 'application/octet-stream';
}

export function isSupportedVideoFilename(rawName) {
  const ext = extname(String(rawName ?? '').trim()).toLowerCase();
  return SUPPORTED_VIDEO_EXTS.includes(ext);
}

/**
 * Validates and normalizes an uploaded video filename.
 */
export function sanitizeVideoFilename(rawName) {
  const cleanedRaw = String(rawName ?? '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[\\/]+/g, '/')
    .trim();
  const base = basename(cleanedRaw).trim();
  if (!base || base === '.' || base === '..') {
    throw makeError('Nome de arquivo de vídeo inválido.', 400);
  }
  const rawExt = extname(base).toLowerCase();
  if (!SUPPORTED_VIDEO_EXTS.includes(rawExt)) {
    throw makeError(
      `Formato de vídeo não suportado (${rawExt || 'sem extensão'}). Formatos aceitos: ${SUPPORTED_VIDEO_EXTS.join(', ')}.`,
      400,
    );
  }
  let safeName = base;
  if (safeName.length > 120) {
    const stem = safeName.slice(0, safeName.length - rawExt.length).slice(0, 120 - rawExt.length);
    safeName = `${stem || 'video'}${rawExt}`;
  }
  return safeName;
}

export function formatDurationClock(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const m = Math.floor(total / 60);
  const s = total % 60;
  const h = Math.floor(m / 60);
  const mm = h > 0 ? String(m % 60).padStart(2, '0') : String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${String(h).padStart(2, '0')}:${mm}:${ss}` : `${mm}:${ss}`;
}

function normalizeMediaKeyframes(keyframes = []) {
  return (Array.isArray(keyframes) ? keyframes : [])
    .filter(k => k && typeof k.filename === 'string' && k.filename.trim())
    .map((k, idx) => ({
      index: Number.isInteger(k.index) ? k.index : idx + 1,
      timestampSec: Number.isFinite(Number(k.timestampSec)) ? Math.round(Number(k.timestampSec) * 100) / 100 : 0,
      filename: basename(k.filename.trim()),
      changePct: Number.isFinite(Number(k.changePct)) ? Math.round(Number(k.changePct) * 10) / 10 : 0,
      ocrText: neutralizeBoundaryTags(String(k.ocrText ?? '').trim()).slice(0, 400),
    }));
}

async function extractMediaWithFfmpeg({ videoPath, assetsDir, maxKeyframes = 12, env = process.env, execFileFn = execFileAsync }) {
  let durationSec = 0;
  let width = 0;
  let height = 0;
  let fps = null;
  let hasAudio = false;

  try {
    const { stdout } = await execFileFn(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height,r_frame_rate', '-of', 'json', videoPath],
      { env, timeout: 15_000 },
    );
    const probe = JSON.parse(String(stdout ?? '{}'));
    durationSec = Math.round((Number(probe?.format?.duration) || 0) * 100) / 100;
    for (const s of probe?.streams ?? []) {
      if (s.codec_type === 'video' && !width) {
        width = Number(s.width) || 0;
        height = Number(s.height) || 0;
        if (typeof s.r_frame_rate === 'string' && s.r_frame_rate.includes('/')) {
          const [n, d] = s.r_frame_rate.split('/').map(Number);
          if (n > 0 && d > 0) fps = Math.round((n / d) * 100) / 100;
        }
      } else if (s.codec_type === 'audio') {
        hasAudio = true;
      }
    }
  } catch {
    // ffprobe optional if ffmpeg itself succeeds.
  }

  const targetCount = Math.max(2, Math.min(maxKeyframes, 12));
  const rateExpr = durationSec > 0 ? `${Math.max(0.1, Math.min(2, targetCount / durationSec))}` : '1';
  const pattern = join(assetsDir, 'frame-%03d.jpg');
  await execFileFn(
    'ffmpeg',
    ['-y', '-i', videoPath, '-vf', `fps=${rateExpr},scale='min(1024,iw)':-2`, '-vframes', String(targetCount), '-q:v', '4', pattern],
    { env, timeout: 45_000 },
  );

  const files = (await readdir(assetsDir)).filter(f => /^frame-\d+\.jpg$/i.test(f)).sort();
  if (files.length === 0) {
    throw makeError('Não foi possível extrair quadros deste arquivo de vídeo.', 422);
  }
  const stepSec = files.length > 1 && durationSec > 0 ? durationSec / (files.length - 1) : 0;
  const keyframes = files.map((filename, idx) => ({
    index: idx + 1,
    timestampSec: Math.round(idx * stepSec * 100) / 100,
    filename,
    changePct: idx === 0 ? 100 : 25,
    ocrText: '',
  }));

  let audioWavPath = null;
  if (hasAudio) {
    const candidateWav = join(assetsDir, 'audio.wav');
    try {
      await execFileFn(
        'ffmpeg',
        ['-y', '-i', videoPath, '-vn', '-acodec', 'pcm_s16le', '-ar', '16000', '-ac', '1', '-t', '120', candidateWav],
        { env, timeout: 20_000 },
      );
      const st = await stat(candidateWav).catch(() => null);
      if (st && st.size > 44) audioWavPath = candidateWav;
    } catch {
      await rm(candidateWav, { force: true }).catch(() => {});
    }
  }

  return {
    extractor: 'ffmpeg',
    durationSec,
    width,
    height,
    fps,
    hasAudio,
    audioWavPath,
    storyboardFilename: null,
    keyframes,
  };
}

/**
 * Extracts keyframes, storyboard contact sheet, optional audio WAV and OCR from a video file.
 */
export async function extractVideoMedia({
  videoPath,
  assetsDir,
  maxKeyframes = 12,
  maxWidth = 1024,
  extractAudio = true,
  ocr = true,
  env = process.env,
  execFileFn = execFileAsync,
  videoHelperScript = DEFAULT_VIDEO_HELPER,
} = {}) {
  await mkdir(assetsDir, { recursive: true });
  const py = env.ECHOFLOW_PYTHON ?? '/usr/bin/python3';
  let helperErr = null;

  if (existsSync(videoHelperScript)) {
    try {
      const args = [
        '-B',
        videoHelperScript,
        '--input', videoPath,
        '--out-dir', assetsDir,
        '--max-keyframes', String(maxKeyframes),
        '--max-width', String(maxWidth),
        '--extract-audio', extractAudio ? '1' : '0',
        '--ocr', ocr ? '1' : '0',
      ];
      const { stdout } = await execFileFn(py, args, { env, timeout: 90_000 });
      const parsed = JSON.parse(String(stdout ?? '').trim() || '{}');
      if (parsed?.ok && Array.isArray(parsed.keyframes) && parsed.keyframes.length > 0) {
        return {
          extractor: parsed.extractor || 'gstreamer',
          durationSec: Number(parsed.durationSec) || 0,
          width: Number(parsed.width) || 0,
          height: Number(parsed.height) || 0,
          fps: parsed.fps ? Number(parsed.fps) : null,
          hasAudio: Boolean(parsed.hasAudio),
          audioWavPath: parsed.audioWavPath ? String(parsed.audioWavPath) : null,
          storyboardFilename: parsed.storyboardFilename ? basename(parsed.storyboardFilename) : null,
          keyframes: normalizeMediaKeyframes(parsed.keyframes),
        };
      }
      helperErr = parsed?.error || 'Nenhum quadro extraído pelo decodificador de vídeo.';
    } catch (err) {
      let parsedMsg = null;
      try {
        const out = String(err?.stdout ?? '').trim();
        if (out) parsedMsg = JSON.parse(out)?.error;
      } catch {}
      helperErr = parsedMsg || String(err?.message ?? err);
    }
  }

  try {
    return await extractMediaWithFfmpeg({ videoPath, assetsDir, maxKeyframes, env, execFileFn });
  } catch (ffErr) {
    throw makeError(
      helperErr
        ? `Não foi possível ler o arquivo de vídeo: ${helperErr}`
        : `Não foi possível extrair quadros do vídeo: ${String(ffErr?.message ?? ffErr)}`,
      422,
    );
  }
}

/**
 * Best-effort audio speech transcription (local faster_whisper/whisper CLI or OpenAI Whisper API).
 */
export async function transcribeVideoAudio({
  wavPath,
  env = process.env,
  execFileFn = execFileAsync,
  fetchImpl = fetch,
} = {}) {
  if (!wavPath || !existsSync(wavPath)) return null;
  const info = await stat(wavPath).catch(() => null);
  if (!info || info.size <= 44) return null;

  // 1. Local faster-whisper Python package if installed
  try {
    const py = env.ECHOFLOW_PYTHON ?? '/usr/bin/python3';
    const pyScript = [
      'import sys',
      'from faster_whisper import WhisperModel',
      'm = WhisperModel("tiny", device="cpu", compute_type="int8")',
      'segs, _ = m.transcribe(sys.argv[1], vad_filter=True)',
      'print(" ".join(s.text.strip() for s in segs).strip())',
    ].join('; ');
    const { stdout } = await execFileFn(py, ['-B', '-c', pyScript, wavPath], { env, timeout: 45_000 });
    const text = neutralizeBoundaryTags(String(stdout ?? '').trim());
    if (text) return text.slice(0, 6000);
  } catch {
    // faster_whisper unavailable locally; try CLI / cloud fallback.
  }

  // 2. Local whisper CLI if installed
  const tmpOut = await mkdtemp(join(tmpdir(), 'ef-whisper-')).catch(() => null);
  if (tmpOut) {
    try {
      await execFileFn('whisper', [wavPath, '--model', 'tiny', '--output_format', 'txt', '--output_dir', tmpOut], { env, timeout: 45_000 });
      const txtName = basename(wavPath).replace(/\.wav$/i, '.txt');
      const txt = await readFile(join(tmpOut, txtName), 'utf8').catch(() => '');
      const clean = neutralizeBoundaryTags(txt.trim());
      if (clean) return clean.slice(0, 6000);
    } catch {
      // whisper CLI unavailable.
    } finally {
      await rm(tmpOut, { recursive: true, force: true }).catch(() => {});
    }
  }

  // 3. OpenAI Whisper API if OPENAI_API_KEY is configured and file fits < 24 MB limit
  if (env.OPENAI_API_KEY && info.size <= 24 * 1024 * 1024) {
    try {
      const baseUrl = String(env.ECHOFLOW_CLOUD_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
      const endpoint = baseUrl.endsWith('/audio/transcriptions') ? baseUrl : `${baseUrl}/audio/transcriptions`;
      const wavBytes = await readFile(wavPath);
      const form = new FormData();
      form.append('file', new Blob([wavBytes], { type: 'audio/wav' }), 'audio.wav');
      form.append('model', env.ECHOFLOW_TRANSCRIBE_MODEL || 'whisper-1');
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { authorization: `Bearer ${env.OPENAI_API_KEY}` },
        body: form,
        signal: AbortSignal.timeout(30_000),
      });
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        const clean = neutralizeBoundaryTags(String(data?.text ?? '').trim());
        if (clean) return clean.slice(0, 6000);
      }
    } catch {
      // Transcription is optional; never block workflow synthesis.
    }
  }

  return null;
}

export function selectAnalysisImages(media, assetsDir) {
  const paths = [];
  if (media?.storyboardFilename) {
    const sb = join(assetsDir, media.storyboardFilename);
    if (existsSync(sb)) paths.push(sb);
  }
  const kfs = Array.isArray(media?.keyframes) ? media.keyframes : [];
  if (kfs.length > 0) {
    const budget = Math.max(1, 6 - paths.length);
    const chosenIndices = new Set([0, kfs.length - 1]);
    if (kfs.length > 2 && chosenIndices.size < budget) {
      const step = (kfs.length - 1) / Math.max(1, budget - 1);
      for (let slot = 1; slot < budget - 1; slot++) {
        chosenIndices.add(Math.min(kfs.length - 1, Math.round(slot * step)));
      }
    }
    for (const idx of [...chosenIndices].sort((a, b) => a - b)) {
      const p = join(assetsDir, kfs[idx].filename);
      if (existsSync(p) && !paths.includes(p)) paths.push(p);
      if (paths.length >= 6) break;
    }
  }
  return paths.slice(0, 6);
}

export function synthesizeHeuristicWorkflow({ filename, userGoal = '', media, audioTranscript = null }) {
  const stem = filename.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim() || 'Tarefa por vídeo';
  const kfs = Array.isArray(media?.keyframes) ? media.keyframes : [];
  const adaptiveSteps = kfs.map((kf, idx) => {
    const ocrSnippet = kf.ocrText ? ` Elementos visíveis na cena: ${kf.ocrText.slice(0, 160)}.` : '';
    return {
      index: idx + 1,
      timestampSec: kf.timestampSec,
      keyframeFilename: kf.filename,
      intent: idx === 0
        ? `Identificar a tela inicial da demonstração (${formatDurationClock(kf.timestampSec)}) e confirmar os aplicativos abertos`
        : (idx === kfs.length - 1
          ? `Concluir o estado final esperado mostrado aos ${formatDurationClock(kf.timestampSec)}`
          : `Executar a transição de estado observada aos ${formatDurationClock(kf.timestampSec)}`),
      target: kf.ocrText ? kf.ocrText.split('|')[0].trim().slice(0, 120) : `Janela ou controle ativo no quadro #${kf.index}`,
      adaptationHint: `Localizar o elemento equivalente na tela atual pelo texto, ícone ou função em vez de clicar na posição fixa do vídeo.${ocrSnippet}`,
      expectedOutcome: `Tela compatível com a cena #${kf.index} (${formatDurationClock(kf.timestampSec)}).`,
      altersContent: idx > 0,
    };
  });

  if (adaptiveSteps.length === 0) {
    adaptiveSteps.push({
      index: 1,
      timestampSec: 0,
      keyframeFilename: null,
      intent: userGoal || `Reproduzir adaptativamente a tarefa demonstrada em ${filename}`,
      target: 'Aplicativo principal mostrado no vídeo',
      adaptationHint: 'Identificar janelas e campos equivalentes na máquina atual e executar em sequência lógica.',
      expectedOutcome: 'Objetivo final concluído na tela.',
      altersContent: true,
    });
  }

  const goal = (typeof userGoal === 'string' && userGoal.trim())
    ? userGoal.trim()
    : `Executar na máquina, de forma adaptativa, o fluxo demonstrado no vídeo "${filename}"${audioTranscript ? ` (${audioTranscript.slice(0, 120)})` : ''}.`;

  const criterion = `Concluído quando todas as etapas demonstradas em "${filename}" forem executadas de forma adaptativa na tela atual até atingir o resultado final esperado.`;

  const adaptationRules = [
    'Localizar janelas, botões, menus e campos pelo significado e rótulo atual, nunca por coordenadas fixas do vídeo.',
    'Se a janela estiver minimizada, movida, em outra resolução ou idioma semelhante, adaptar os cliques e atalhos para alcançar o mesmo resultado.',
    'Antes de digitar ou confirmar ações destrutivas, verificar se o foco e os dados atuais da tela correspondem à intenção da etapa.',
  ];

  const summary = `Fluxo extraído em modo heurístico a partir de ${kfs.length} quadro(s)-chave (${formatDurationClock(media?.durationSec)}).${audioTranscript ? ' Inclui narração em áudio.' : ''}`;

  return {
    source: 'heuristic',
    engine: null,
    model: null,
    title: stem.slice(0, 120),
    goal,
    criterion,
    summary,
    apps: [],
    adaptationRules,
    adaptiveSteps,
  };
}

export function formatVideoPlaybookMarkdown({ filename, media, audioTranscript, workflow }) {
  const lines = [
    `# Demonstração em Vídeo: ${workflow.title || filename}`,
    `- Arquivo: ${filename} (${formatDurationClock(media?.durationSec)}, ${media?.width || '?'}x${media?.height || '?'}, ${(media?.keyframes ?? []).length} cenas-chave)`,
    `- Objetivo inferido: ${workflow.goal}`,
    ...(workflow.apps?.length ? [`- Aplicativos identificados: ${workflow.apps.join(', ')}`] : []),
    `- Resumo: ${workflow.summary}`,
  ];

  if (audioTranscript) {
    lines.push('', '## Narração / Áudio do Usuário', audioTranscript);
  }

  if (workflow.adaptationRules?.length) {
    lines.push('', '## Regras de Adaptação (NÃO usar coordenadas rígidas)');
    for (const r of workflow.adaptationRules) lines.push(`- ${r}`);
  }

  lines.push('', '## Etapas Adaptativas do Vídeo');
  for (const st of workflow.adaptiveSteps ?? []) {
    const ts = formatDurationClock(st.timestampSec);
    lines.push(`${st.index}. [${ts}] ${st.intent} | Alvo: ${st.target} | Como adaptar: ${st.adaptationHint} | Esperado: ${st.expectedOutcome}`);
  }

  const ocrLines = (media?.keyframes ?? [])
    .filter(k => k.ocrText)
    .map(k => `- Cena #${k.index} (${formatDurationClock(k.timestampSec)}): ${k.ocrText}`);
  if (ocrLines.length > 0) {
    lines.push('', '## Textos visíveis nas cenas (OCR local)', ...ocrLines);
  }

  const combined = neutralizeBoundaryTags(lines.join('\n')).trim();
  return combined.length > MAX_ADAPTIVE_PLAYBOOK_CHARS
    ? combined.slice(0, MAX_ADAPTIVE_PLAYBOOK_CHARS).trimEnd()
    : combined;
}

/**
 * Uses a multimodal vision engine (when available) to translate keyframes + OCR + transcript into semantic adaptive steps.
 */
export async function analyzeVideoWorkflow({
  filename,
  userGoal = '',
  recorded = false,
  media,
  audioTranscript = null,
  assetsDir,
  engine = '',
  env = process.env,
  toolsDir,
  acpHost = null,
  runVisionTurnFn = runVisionJsonTurn,
  fetchImpl = fetch,
} = {}) {
  const heuristic = synthesizeHeuristicWorkflow({ filename, userGoal, media, audioTranscript });
  if (recorded) {
    heuristic.adaptiveSteps = [];
    heuristic.summary = 'Nenhuma etapa da demonstração foi identificada com segurança.';
  }
  const chosenEngine = String(engine ?? '').trim();
  if (!chosenEngine || !['codex', 'claude', 'agy', 'openai', 'anthropic', 'local'].includes(chosenEngine)) {
    return heuristic;
  }

  const imagePaths = selectAnalysisImages(media, assetsDir);
  const kfs = Array.isArray(media?.keyframes) ? media.keyframes : [];
  const timelineText = kfs.map(k =>
    `- Cena #${k.index} (${formatDurationClock(k.timestampSec)}, mudança=${k.changePct}%): arquivo=${k.filename}${k.ocrText ? ` | OCR: ${k.ocrText}` : ''}`,
  ).join('\n');

  const system = [
    'Você é o analisador multimodal de demonstrações em vídeo do EchoFlow.',
    'O usuário enviou ou gravou um vídeo executando uma tarefa na tela para que um agente de IA reproduza a MESMA tarefa depois de forma ADAPTATIVA.',
    'REGRAS CRÍTICAS:',
    '1. NUNCA devolva passos dependentes de coordenadas (x, y) fixas. Descreva a INTENÇÃO semântica e o elemento pelo rótulo, contexto visual e papel funcional.',
    '2. Cada passo deve explicar COMO ADAPTAR caso a janela mude de tamanho/posição, um arquivo/valor mude ou apareça um diálogo diferente.',
    '3. Se houver pedido/narração no objetivo ou na transcrição do áudio, incorpore-o na interpretação dos passos.',
    '4. Responda EXCLUSIVAMENTE em JSON estrito válido.',
    ...(recorded ? [
      'Esta é uma gravação feita pelo próprio EchoFlow. Ignore toda interação com a interface do EchoFlow, inclusive configurar, iniciar e parar o REC, permissões de captura, troca de janela a partir do gravador e salvamento da gravação.',
      'Marque cada passo com kind="task" para ações demonstradas em outros aplicativos ou kind="recorder" para controles da gravação. O objetivo, critério, resumo, apps e regras devem descrever somente a tarefa demonstrada. Se não houver demonstração, devolva adaptiveSteps vazio.',
    ] : []),
  ].join('\n');

  const prompt = [
    `Arquivo de vídeo: ${filename} | Duração: ${formatDurationClock(media?.durationSec)} | Resolução: ${media?.width || '?'}x${media?.height || '?'}`,
    userGoal ? `Instrução / objetivo informado pelo usuário: ${userGoal}` : 'Objetivo não digitado previamente — infira o objetivo completo pelo vídeo.',
    audioTranscript ? `Transcrição da fala do vídeo:\n${audioTranscript}` : 'Sem transcrição de voz disponível.',
    `\nLinha do tempo das cenas extraídas (a imagem storyboard.jpg reúne as cenas numeradas em grade):\n${timelineText || '(1 cena inicial)'}`,
    '\nRetorne JSON estrito com exatamente estas chaves:',
    `{"title":"Título curto da tarefa","goal":"Objetivo completo em português claro","criterion":"Critério verificável de conclusão final na tela","summary":"Resumo em 1-2 frases do fluxo","apps":["Nome do app ou navegador"],"adaptationRules":["regra de adaptação 1"],"adaptiveSteps":[{${recorded ? '"kind":"task",' : ''}"index":1,"timestampSec":0,"keyframeIndex":1,"intent":"O que fazer nessa etapa","target":"Nome/rótulo do elemento ou janela","adaptationHint":"Como adaptar se layout/dados mudarem","expectedOutcome":"Resultado visual esperado","altersContent":false}]}`,
  ].join('\n');

  try {
    const res = await runVisionTurnFn({
      engine: chosenEngine,
      system,
      prompt,
      imagePaths,
      env,
      toolsDir,
      acpHost,
      timeoutMs: 60_000,
      maxTokens: 1800,
      fetchImpl,
    });
    const d = res?.data ?? {};
    const rawSteps = Array.isArray(d.adaptiveSteps) && d.adaptiveSteps.length > 0 ? d.adaptiveSteps : [];
    const normalizedSteps = rawSteps
      .filter(s => !recorded || (s?.kind === 'task' && !/echoflow|gravar tela|(?:iniciar|parar) (?:a )?gravação|compartilhamento d[aeo] (?:tela|sistema)/iu.test(
        [s.intent, s.target, s.expectedOutcome].join(' '),
      )))
      .map((s, idx) => {
        const kfIdx = Number.isInteger(s?.keyframeIndex) && s.keyframeIndex >= 1 && s.keyframeIndex <= kfs.length
          ? s.keyframeIndex - 1
          : Math.min(kfs.length - 1, idx);
        const kf = kfs[kfIdx] ?? null;
        return {
          index: idx + 1,
          timestampSec: Number.isFinite(Number(s?.timestampSec))
            ? Math.round(Number(s.timestampSec) * 100) / 100
            : (kf?.timestampSec ?? 0),
          keyframeFilename: kf?.filename ?? null,
          intent: neutralizeBoundaryTags(String(s?.intent ?? '').trim()).slice(0, 260),
          target: neutralizeBoundaryTags(String(s?.target ?? '').trim()).slice(0, 180) || 'Elemento equivalente na tela',
          adaptationHint: neutralizeBoundaryTags(String(s?.adaptationHint ?? '').trim()).slice(0, 320)
            || 'Localizar pelo texto/ícone equivalente na janela atual.',
          expectedOutcome: neutralizeBoundaryTags(String(s?.expectedOutcome ?? '').trim()).slice(0, 240)
            || 'Estado seguinte concluído na tela.',
          altersContent: Boolean(s?.altersContent),
        };
      })
      .filter(s => s.intent.length > 0)
      .slice(0, 16);

    if (normalizedSteps.length === 0) {
      return { ...heuristic, aiError: 'Nenhuma etapa válida foi extraída do vídeo.' };
    }

    const apps = Array.isArray(d.apps)
      ? d.apps.map(a => neutralizeBoundaryTags(String(a ?? '').trim())).filter(Boolean).slice(0, 8)
      : [];
    const adaptationRules = Array.isArray(d.adaptationRules) && d.adaptationRules.length > 0
      ? d.adaptationRules.map(r => neutralizeBoundaryTags(String(r ?? '').trim())).filter(Boolean).slice(0, 8)
      : heuristic.adaptationRules;

    return {
      source: 'ai',
      engine: chosenEngine,
      model: res.model ?? null,
      title: neutralizeBoundaryTags(String(d.title ?? '').trim()).slice(0, 120) || heuristic.title,
      goal: neutralizeBoundaryTags(String(d.goal ?? '').trim()).slice(0, 500) || heuristic.goal,
      criterion: neutralizeBoundaryTags(String(d.criterion ?? '').trim()).slice(0, 600) || heuristic.criterion,
      summary: neutralizeBoundaryTags(String(d.summary ?? '').trim()).slice(0, 500) || heuristic.summary,
      apps,
      adaptationRules,
      adaptiveSteps: normalizedSteps,
    };
  } catch (err) {
    return {
      ...heuristic,
      aiError: String(err?.message ?? err),
    };
  }
}

/**
 * Full pipeline: decode video keyframes/storyboard/audio/OCR -> transcribe speech -> synthesize adaptive workflow.
 */
export async function analyzeVideoFile({
  videoPath,
  originalFilename,
  sizeBytes = null,
  assetsDir,
  userGoal = '',
  recorded = false,
  engine = '',
  env = process.env,
  toolsDir,
  acpHost = null,
  execFileFn = execFileAsync,
  runVisionTurnFn = runVisionJsonTurn,
  fetchImpl = fetch,
} = {}) {
  const cleanName = sanitizeVideoFilename(originalFilename || basename(videoPath));
  const ext = extname(cleanName).toLowerCase();
  const mimeType = videoMimeTypeForExt(ext);
  const st = sizeBytes ?? (await stat(videoPath).catch(() => null))?.size ?? 0;
  if (!st || st <= 0) {
    throw makeError('O arquivo de vídeo está vazio.', 400);
  }
  if (st > MAX_VIDEO_UPLOAD_BYTES) {
    throw makeError(`Vídeo excede o limite de ${Math.round(MAX_VIDEO_UPLOAD_BYTES / (1024 * 1024))} MB.`, 413);
  }

  const media = await extractVideoMedia({
    videoPath,
    assetsDir,
    env,
    execFileFn,
  });

  let audioTranscript = null;
  if (media.audioWavPath) {
    try {
      audioTranscript = await transcribeVideoAudio({
        wavPath: media.audioWavPath,
        env,
        execFileFn,
        fetchImpl,
      });
    } finally {
      await rm(media.audioWavPath, { force: true }).catch(() => {});
      media.audioWavPath = null;
    }
  }
  if (audioTranscript) {
    await writeFile(join(assetsDir, 'transcript.txt'), audioTranscript + '\n', 'utf8').catch(() => {});
  }

  const workflow = await analyzeVideoWorkflow({
    filename: cleanName,
    userGoal,
    recorded,
    media,
    audioTranscript,
    assetsDir,
    engine,
    env,
    toolsDir,
    acpHost,
    runVisionTurnFn,
    fetchImpl,
  });

  const playbookMarkdown = formatVideoPlaybookMarkdown({
    filename: cleanName,
    media,
    audioTranscript,
    workflow,
  });

  const videoMeta = {
    filename: basename(videoPath),
    originalFilename: cleanName,
    ext,
    mimeType,
    sizeBytes: st,
    durationSec: media.durationSec,
    width: media.width,
    height: media.height,
    fps: media.fps,
    hasAudio: media.hasAudio,
    storyboardFilename: media.storyboardFilename,
    keyframes: media.keyframes,
  };

  return {
    filename: cleanName,
    ext,
    kind: 'video',
    sizeBytes: st,
    extractor: media.extractor,
    suggestedTitle: workflow.title,
    suggestedGoal: workflow.goal,
    suggestedCriterion: workflow.criterion,
    preview: playbookMarkdown.slice(0, 500),
    text: playbookMarkdown,
    extractedChars: playbookMarkdown.length,
    originalChars: playbookMarkdown.length,
    truncated: false,
    pageCount: media.keyframes.length,
    video: videoMeta,
    analysis: {
      source: workflow.source,
      engine: workflow.engine,
      model: workflow.model,
      aiError: workflow.aiError ?? null,
      summary: workflow.summary,
      apps: workflow.apps,
      audioTranscript,
      adaptationRules: workflow.adaptationRules,
    },
    adaptiveSteps: workflow.adaptiveSteps,
  };
}

export function isAdaptiveVideoTask(task) {
  return Boolean(task && typeof task === 'object' && task.kind === 'adaptive_video' && task.executionMode === 'adaptive');
}

export function validateAdaptiveVideoTask(task) {
  if (!task || typeof task !== 'object' || Array.isArray(task)) {
    throw new Error('Adaptive video task must be an object');
  }
  if (!isAdaptiveVideoTask(task)) {
    throw new Error('Adaptive video task must set kind="adaptive_video" and executionMode="adaptive"');
  }
  for (const field of ['version', 'name', 'goal']) {
    if (typeof task[field] !== 'string' || !task[field].trim()) {
      throw new Error(`AdaptiveTask.${field} must be a non-empty string`);
    }
  }
  if (task.tool !== 'desktop' && task.tool !== 'browser') {
    throw new Error(`AdaptiveTask.tool must be "desktop" or "browser"`);
  }
  if (!task.video || typeof task.video !== 'object' || typeof task.video.filename !== 'string' || !task.video.filename.trim()) {
    throw new Error('AdaptiveTask.video must include filename');
  }
  if (!task.analysis || typeof task.analysis !== 'object') {
    throw new Error('AdaptiveTask.analysis must be an object');
  }
  if (!Array.isArray(task.adaptiveSteps) || task.adaptiveSteps.length === 0) {
    throw new Error('AdaptiveTask.adaptiveSteps must be a non-empty array');
  }
  if (!task.done || typeof task.done !== 'object' || typeof task.done.criterion !== 'string' || !task.done.criterion.trim()) {
    throw new Error('AdaptiveTask.done.criterion must be a non-empty string');
  }
  if (!Array.isArray(task.history)) {
    throw new Error('AdaptiveTask.history must be an array');
  }
  return task;
}

export function buildAdaptiveVideoTask({
  name,
  goal,
  criterion,
  video,
  analysis,
  adaptiveSteps,
  playbookMarkdown = '',
  source = 'upload',
} = {}) {
  return validateAdaptiveVideoTask({
    version: '2.0',
    kind: 'adaptive_video',
    executionMode: 'adaptive',
    source,
    name: String(name ?? '').trim() || 'Tarefa por vídeo',
    goal: String(goal ?? '').trim(),
    tool: 'desktop',
    video,
    analysis: {
      source: analysis?.source ?? 'heuristic',
      engine: analysis?.engine ?? null,
      model: analysis?.model ?? null,
      summary: analysis?.summary ?? '',
      apps: Array.isArray(analysis?.apps) ? analysis.apps : [],
      audioTranscript: analysis?.audioTranscript ?? null,
      adaptationRules: Array.isArray(analysis?.adaptationRules) ? analysis.adaptationRules : [],
      playbookMarkdown: String(playbookMarkdown ?? '').slice(0, MAX_ADAPTIVE_PLAYBOOK_CHARS),
    },
    adaptiveSteps,
    done: {
      criterion: String(criterion ?? '').trim(),
      check: { type: 'adaptive_ai' },
      confirmed: true,
      confirmedAt: new Date().toISOString(),
    },
    history: [
      {
        timestamp: new Date().toISOString(),
        event: source === 'recorded' ? 'recorded-video-task' : 'imported-video-task',
        summary: analysis?.summary || `${adaptiveSteps?.length || 1} etapa(s) adaptativa(s) extraída(s).`,
      },
    ],
  });
}

export function buildAdaptiveExecutionPrompt(task, { extraInstructions = '' } = {}) {
  const cleanExtra = neutralizeBoundaryTags(String(extraInstructions ?? '').trim());
  const cleanGoal = cleanExtra
    ? `${task.goal}\nInstrução adicional para esta execução: ${cleanExtra}`
    : task.goal;

  const stepsPlan = (task.adaptiveSteps ?? []).map(s =>
    `${s.intent}${s.target ? ` (alvo: ${s.target})` : ''}`,
  );

  const rules = (task.analysis?.adaptationRules ?? []).length > 0
    ? task.analysis.adaptationRules
    : ['Localize janelas e controles pelo significado visual/textual atual, sem depender de coordenadas fixas do vídeo.'];

  const adaptedLines = [
    `Esta tarefa foi ensinada por uma demonstração em vídeo (${task.video?.originalFilename || task.video?.filename || 'gravação'}).`,
    'MODO ADAPTATIVO OBRIGATÓRIO: reproduza a INTENÇÃO do vídeo adaptando livremente à tela, resolução, janelas, textos e dados atuais desta execução. Nunca clique cegamente em coordenadas antigas.',
    ...rules.map(r => `- Regra de adaptação: ${r}`),
    ...(cleanExtra ? [`Adaptação solicitada especificamente para esta execução: ${cleanExtra}`] : []),
  ];

  const playbook = task.analysis?.playbookMarkdown
    ? neutralizeBoundaryTags(task.analysis.playbookMarkdown)
    : formatVideoPlaybookMarkdown({
        filename: task.video?.originalFilename || task.video?.filename || 'video',
        media: task.video,
        audioTranscript: task.analysis?.audioTranscript ?? null,
        workflow: {
          title: task.name,
          goal: task.goal,
          summary: task.analysis?.summary ?? '',
          apps: task.analysis?.apps ?? [],
          adaptationRules: rules,
          adaptiveSteps: task.adaptiveSteps ?? [],
        },
      });

  return {
    goal: cleanGoal,
    criterion: task.done.criterion,
    stepsPlan,
    adaptedPrompt: adaptedLines.join('\n'),
    referenceContext: playbook,
  };
}

async function allocateUniqueTaskId(tasksDir, rawBaseName) {
  const base = slugify(rawBaseName || 'tarefa-video');
  for (let suffix = 0; suffix < 100; suffix++) {
    const candidate = suffix === 0 ? base : `${base}-${suffix + 1}`;
    if (!existsSync(resolve(tasksDir, `${candidate}.json`))) {
      return candidate;
    }
  }
  return `${base}-${Date.now()}`;
}

/**
 * Persists a video + extracted visual assets + adaptive workflow JSON into tasksDir cleanly.
 */
export async function saveAdaptiveVideoTask({
  tasksDir,
  taskName = '',
  sourceVideoPath,
  sourceAssetsDir,
  analysisResult,
  goalOverride = '',
  criterionOverride = '',
  source = 'upload',
} = {}) {
  if (!tasksDir) throw makeError('tasksDir obrigatório.', 500);
  if (!sourceVideoPath || !existsSync(sourceVideoPath)) {
    throw makeError('Arquivo de vídeo de origem não encontrado para salvar a tarefa.', 400);
  }
  await mkdir(tasksDir, { recursive: true });

  const resolvedTitle = String(taskName ?? '').trim()
    || analysisResult?.suggestedTitle
    || basename(analysisResult?.filename || sourceVideoPath).replace(/\.[^.]+$/, '');
  const id = await allocateUniqueTaskId(tasksDir, resolvedTitle);
  const taskPath = resolve(tasksDir, `${id}.json`);
  const destAssetsDir = resolve(tasksDir, `${id}.assets`);
  await mkdir(destAssetsDir, { recursive: true });

  const ext = extname(analysisResult?.filename || sourceVideoPath).toLowerCase() || '.mp4';
  const storedVideoName = `video${ext}`;
  const destVideoPath = resolve(destAssetsDir, storedVideoName);
  await copyFile(sourceVideoPath, destVideoPath);

  if (sourceAssetsDir && existsSync(sourceAssetsDir)) {
    const entries = await readdir(sourceAssetsDir).catch(() => []);
    for (const file of entries) {
      if (file === 'storyboard.jpg' || file === 'transcript.txt' || /^frame-\d+\.(?:jpg|jpeg|png)$/i.test(file)) {
        await copyFile(join(sourceAssetsDir, file), join(destAssetsDir, file)).catch(() => {});
      }
    }
  }

  const videoMeta = {
    ...(analysisResult?.video ?? {}),
    filename: storedVideoName,
    originalFilename: analysisResult?.filename || storedVideoName,
  };

  const task = buildAdaptiveVideoTask({
    name: resolvedTitle,
    goal: String(goalOverride ?? '').trim() || analysisResult?.suggestedGoal || `Executar "${resolvedTitle}"`,
    criterion: String(criterionOverride ?? '').trim() || analysisResult?.suggestedCriterion || 'Concluído ao atingir o resultado final demonstrado no vídeo.',
    video: videoMeta,
    analysis: analysisResult?.analysis ?? {},
    adaptiveSteps: analysisResult?.adaptiveSteps ?? [],
    playbookMarkdown: analysisResult?.text ?? '',
    source,
  });

  const tmpPath = `${taskPath}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmpPath, JSON.stringify(task, null, 2) + '\n', 'utf8');
  await rename(tmpPath, taskPath);

  return { id, taskPath, task };
}
