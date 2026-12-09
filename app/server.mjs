import { execFile, spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, realpathSync, watch } from 'node:fs';
import { copyFile, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createAcceptanceServer } from '../scripts/acceptance-server.mjs';
import { ACP_SERVER_NAME, killProcessTree, runHarnessGoal } from '../scripts/harness-run.mjs';
import { AgyAcpSessionHost, supportsAgyAcp } from '../scripts/acp-client.mjs';
import { resolveAgyBinary, resolveClaudeBinary, resolveCodexBinary, resolveHarnessBinary } from '../scripts/claude-desktop-autonomous.mjs';
import { runFast } from '../scripts/fast-run.mjs';
import { buildOrchestratorTeam, runOrchestrated } from '../scripts/orchestrator.mjs';
import { mergePlaybooks } from '../scripts/virtual-memory.mjs';
import { DesktopSession } from '../dist/desktop.js';
import { PROFILE_NAMES } from '../dist/profiles.js';
import {
  SUPPORTED_FALLBACK_HARNESSES,
  inspectTaskVerification,
  pointOfStep,
  recordTask,
  repairTaskFromAssetsDir,
  replayTask,
  slugify,
  validateTask,
} from '../scripts/task.mjs';
import {
  APP_SECRETS_FILENAME,
  applyAppConfigToEnv,
  applyAppSecretsToEnv,
  augmentProcessPath,
  defaultConfigPath,
  defaultDataDir,
  defaultToolsDir,
  enableGlobalSpaceLinux,
  installLocalTool,
  loadAppConfig,
  loadAppSecrets,
  loginLocalTool,
  runPreflight,
  saveAppConfig,
  saveAppSecrets,
  summarizeSecrets,
} from './env-setup.mjs';
import {
  defaultMemoriesDir,
  deleteMemory,
  formatMemoriesForPrompt,
  isValidDurableBullet,
  listMemories,
  mergeMemoryBullets,
  normalizeEntityMemoryId,
  readMemory,
  saveMemory,
} from './memory-store.mjs';
import {
  MAX_ATTACHED_DOCS,
  MAX_TOTAL_CONTEXT_CHARS,
  MAX_UPLOAD_BYTES,
  formatReferenceDocumentsForPrompt,
  parseReferenceDocument,
} from './document-parser.mjs';
import { extractRunMemories, prepareTaskPlan } from './prompt-adapter.mjs';
import { createScreenRecorder } from './screen-recorder.mjs';
import { applySetupAction, diagnoseSetupWithAi } from './setup-assistant.mjs';
import {
  MAX_VIDEO_UPLOAD_BYTES,
  analyzeVideoFile,
  buildAdaptiveExecutionPrompt,
  isAdaptiveVideoTask,
  isSupportedVideoFilename,
  sanitizeVideoFilename,
  saveAdaptiveVideoTask,
  validateAdaptiveVideoTask,
  videoMimeTypeForExt,
} from './video-analyzer.mjs';

const APP_DIR = fileURLToPath(new URL('./', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const SCREENSHOT_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' };
const HARNESS_RUN_SCRIPT = resolve(REPO_ROOT, 'scripts/harness-run.mjs');
const MCP_SERVER_ENTRY = resolve(REPO_ROOT, 'dist/index.js');

const MAX_BODY_BYTES = 256 * 1024;
const SSE_POLL_MS = 150;

function imageContentType(filename) {
  const lower = String(filename ?? '').toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  return null;
}

export function isLoopbackHost(hostHeader) {
  if (typeof hostHeader !== 'string' || !hostHeader.trim()) return false;
  const host = hostHeader.trim().toLowerCase();
  return /^127\.0\.0\.1(?::\d+)?$/.test(host)
    || /^localhost(?::\d+)?$/.test(host)
    || /^\[::1\](?::\d+)?$/.test(host);
}

function isLoopbackOrigin(originHeader) {
  if (!originHeader) return true;
  try {
    const parsed = new URL(originHeader);
    return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]' || parsed.hostname === '::1';
  } catch {
    return false;
  }
}

function safeTokenMatch(expected, candidate) {
  if (typeof candidate !== 'string' || !candidate) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(candidate, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function extractRequestToken(req, urlObj) {
  const queryToken = urlObj.searchParams.get('token');
  if (queryToken) return queryToken;
  const headerToken = req.headers['x-echoflow-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) return headerToken.trim();
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  return '';
}

function sanitizeId(raw) {
  const cleaned = String(raw ?? '').trim();
  if (!/^[a-zA-Z0-9._-]+$/.test(cleaned)) return null;
  if (cleaned === '.' || cleaned === '..' || cleaned.includes('..')) return null;
  return cleaned;
}

function expandCompoundStage(stage) {
  const clean = String(stage ?? '').trim();
  if (!clean) return [];
  const routeFromMatch = clean.match(
    /^(?:ver|veja|mostrar?|mostre|calcular?|calcule|tra[cç]ar|trace|pesquisar?|pesquise|buscar?|busque)?\s*como\s+chegar\s+(?:em|na|no|ao|[àa])\s+(.+?)\s+(?:saindo\s+d[eo]|partindo\s+d[eo]|do|da|de)\s+(.+)$/i,
  ) ?? clean.match(
    /^(?:ver|veja|mostrar?|mostre|calcular?|calcule|tra[cç]ar|trace|pesquisar?|pesquise)?\s*(?:a\s+)?rota\s+(?:de|do|da)\s+(.+?)\s+(?:para|at[ée]|ao|[àa])\s+(.+)$/i,
  );
  if (routeFromMatch) {
    const isFromToOrder = /\brota\s+(?:de|do|da)\b/i.test(clean);
    const dest = (isFromToOrder ? routeFromMatch[2] : routeFromMatch[1]).trim().replace(/[.;,]+$/, '');
    const orig = (isFromToOrder ? routeFromMatch[1] : routeFromMatch[2]).trim().replace(/[.;,]+$/, '');
    if (dest && orig) {
      return [
        `Pesquisar ${dest}`,
        `Abrir a localização de ${dest} no Google Maps`,
        `Pesquisar ${orig} como ponto de partida em Rotas`,
        `Pesquisar e exibir a rota na tela`,
      ];
    }
  }
  const routeDestOnlyMatch = clean.match(
    /^(?:ver|veja|mostrar?|mostre|calcular?|calcule|tra[cç]ar|trace)?\s*como\s+chegar\s+(?:em|na|no|ao|[àa])\s+(.+)$/i,
  );
  if (routeDestOnlyMatch) {
    const dest = routeDestOnlyMatch[1].trim().replace(/[.;,]+$/, '');
    if (dest) {
      return [
        `Pesquisar ${dest}`,
        `Abrir a localização de ${dest} no Google Maps`,
        'Exibir opções de rota na tela',
      ];
    }
  }
  return [clean];
}

export function splitGoalStages(cleanGoal) {
  const normalized = String(cleanGoal ?? '')
    .replace(/\s*->\s*/g, '\n')
    .replace(/,\s+(?=\S)/g, '\n')
    .replace(/\s+(?:e depois|depois|ent[aã]o|em seguida)\s+/gi, '\n')
    .replace(/\s+e\s+(?=(?:abr[ia]r?|pesquis[ae]r?|busc[ae]r?|procur[ae]r?|pass[ae]r?|avan[cç][ae]r?|termin[ae]r?|complet[ae]r?|conclu[ia]r?|venc[ae]r?|ven[cç]a|finaliz[ae]r?|entr[ae]r?|cliqu?e|clicar|selecion[ae]r?|jog(?:ar|ue)|baix[ae]r?|export[ae]r?|preench[ae]r?|digit[ae]r?|escrev[ae]r?|envi[ae]r?|confirm[ae]r?|reinici[ae]r?|limp[ae]r?|volt[ae]r?|verifi(?:car|que)|fech[ae]r?|veja|ver|mostr[ae]r?|calcul[ae]r?|tra[cç][ae]r?|encontr[ae]r?|localiz[ae]r?|descubr[ae]|descobrir|cheg[ae]r?|compar[ae]r?|confer[ie]r?|cri[ae]r?|edit[ae]r?|salv[ae]r?|organiz[ae]r?)\b)/gi, '\n');
  const rawStages = normalized.split('\n').map(s => s.trim().replace(/[.;,]+$/, '')).filter(Boolean);
  const stages = rawStages.flatMap(expandCompoundStage);
  return stages.length > 0 ? stages : [String(cleanGoal ?? '').trim()].filter(Boolean);
}

export function resolveAutoProfile(goal, mode = 'desktop') {
  const text = String(goal ?? '');
  if (/\b(jog[aeo]r?|game|canvas|power\s*bi|pbix|desenh[ae]r?|ícone|icone|pequen[oa]|pixel|planilha|gráfico|grafico)\b/i.test(text)) {
    return 'max';
  }
  if (mode === 'browser' || /\b(preencher|formulário|formulario|botão|botao|inspecion[ae]r?|resum[ao]|ler)\b/i.test(text)) {
    return 'eco';
  }
  return 'balanced';
}

export function proposeGoalCriterion({ goal, mode = 'desktop', monitor = 0 }) {
  const cleanGoal = String(goal ?? '').trim().replace(/\s+/g, ' ');
  if (!cleanGoal) {
    throw new Error('Objetivo obrigatório para propor o critério de pronto.');
  }
  const lower = cleanGoal.toLowerCase();
  const stages = splitGoalStages(cleanGoal);
  const checklist = [];
  const warnings = [];

  const hasSearch = /\b(pesquis[ae]r?|busc[ae]r?|busque|procur[ae]r?|google)\b/i.test(lower);
  const hasAdvance = /\b(pass[ae]r?|avan[cç][ae]r?|pr[oó]xim[ao]|entr[ae]r?|fase|n[ií]vel|level)\b/i.test(lower);
  const hasGame = /\b(jogo|jogar|jogue|fase|n[ií]vel|level|gameplay)\b/i.test(lower);
  const hasFirstPage = /\bprimeira\s+p[aá]gina\b/i.test(lower);

  if (/\b(baix[ae]r?|download|csv|arquiv[oa]s?|export[ae]r?)\b/i.test(lower)) {
    checklist.push('Arquivo ou download solicitado concluído e verificado');
  }
  if (hasSearch) {
    checklist.push('Pesquisa submetida e resultados relevantes carregados na tela');
  }
  if (hasAdvance || hasFirstPage) {
    checklist.push(
      hasSearch
        ? 'Destino avançado após a busca (página/etapa ou resultado alvo aberto — não parar apenas na lista inicial de resultados)'
        : 'Avanço de página ou etapa solicitado visível e concluído na tela',
    );
  }
  if (/\b(preench[ae]r?|digit[ae]r?|escrev[ae]r?|formul[aá]rio|campo|envi[ae]r?|confirm[ae]r?)\b/i.test(lower)) {
    checklist.push('Texto inserido no campo correto e confirmação visível na tela');
  }
  if (/\b(reinici[ae]r?|limp[ae]r?|reset(?:ar|e)?|volt[ae]r?)\b/i.test(lower)) {
    checklist.push('Estado final limpo ou reiniciado conforme solicitado');
  }
  if (/\b(abr[ia]r?|naveg[ae]r?|acess[ae]r?|clic[ae]r?|selecion[ae]r?)\b/i.test(lower) && !hasSearch) {
    checklist.push('Tela ou elemento alvo visível e no estado esperado na captura final');
  }
  if (checklist.length === 0) {
    checklist.push('Estado final esperado visível e comprovado na captura final');
  }

  if (hasFirstPage || (hasSearch && hasGame)) {
    warnings.push(
      'Objetivo possivelmente ambíguo: você quer chegar ao fim da primeira página de resultados do Google (ou ir à página 2), ou abrir um resultado do jogo e concluir a primeira fase?',
    );
  }

  const mon = Number.isInteger(monitor) ? monitor : 0;
  checklist.push(
    mode === 'browser'
      ? 'Sessão do navegador fixture encerrada sem erros após verificação final'
      : `Sessão do desktop real (monitor ${mon}) encerrada com stop após validar a captura final`,
  );

  const surface = mode === 'browser'
    ? 'no navegador fixture'
    : `no desktop real (monitor ${mon})`;

  let criterion;
  if (stages.length > 1) {
    const stageLines = stages.map((st, idx) => `${idx + 1}. ${st}`).join('\n');
    const noteLine = hasSearch && (hasAdvance || hasFirstPage)
      ? '\nNão interromper apenas na lista ou rodapé da busca se a etapa final pedir avanço ou abertura de resultado.'
      : '';
    criterion = `Concluído ${surface} quando a captura final comprovar todas as etapas de "${cleanGoal}":\n${stageLines}${noteLine}\nEncerrar sem erros pendentes.`;
  } else {
    const detail = checklist[0].charAt(0).toLowerCase() + checklist[0].slice(1);
    criterion = `Concluído ${surface} quando a captura final comprovar "${cleanGoal}" — ${detail}, sem erros pendentes.`;
  }

  return {
    goal: cleanGoal,
    mode,
    monitor: mode === 'desktop' ? mon : null,
    criterion,
    checklist,
    stages,
    warnings,
  };
}

export function classifyStepMutation(step) {
  const action = String(step?.args?.action ?? '').toLowerCase();
  if (action === 'type' || action === 'fill') {
    const sample = typeof step?.args?.text === 'string' && step.args.text.length > 0
      ? `: "${step.args.text.slice(0, 32)}${step.args.text.length > 32 ? '…' : ''}"`
      : '';
    return {
      altersContent: true,
      label: 'altera conteúdo',
      reason: `Digita texto${sample}`,
    };
  }
  if (action === 'key') {
    const keys = Array.isArray(step?.args?.keys) ? step.args.keys.map(k => String(k)) : [];
    const mutating = keys.filter(k => ['enter', 'delete', 'backspace'].includes(k.toLowerCase()));
    if (mutating.length > 0) {
      return {
        altersContent: true,
        label: 'altera conteúdo',
        reason: `Pressiona ${mutating.join(' + ')}`,
      };
    }
  }
  return {
    altersContent: false,
    label: null,
    reason: null,
  };
}

export function normalizeAuditLine(record, index, runId) {
  if (!record || typeof record !== 'object') return null;
  const isBrowser = record.action && typeof record.action === 'object';
  const action = isBrowser ? String(record.action.action ?? 'unknown') : String(record.action ?? 'unknown');
  const params = isBrowser ? record.action : (record.params ?? { action });
  const screenshot = isBrowser
    ? (typeof record.screenshot === 'string' ? record.screenshot : null)
    : (typeof record.after === 'string' ? record.after : (typeof record.result?.screenshot === 'string' ? record.result.screenshot : null));
  const ok = isBrowser ? !record.error : record.ok !== false;
  return {
    index,
    step: record.step ?? index + 1,
    timestamp: record.timestamp ?? new Date().toISOString(),
    action,
    params,
    ok,
    durationMs: typeof record.durationMs === 'number' ? record.durationMs : null,
    screenshot,
    screenshotUrl: screenshot && basename(screenshot) === screenshot
      ? `/api/runs/${encodeURIComponent(runId)}/screenshots/${encodeURIComponent(screenshot)}`
      : null,
    state: isBrowser ? (record.state ?? null) : (record.result ?? null),
    error: record.error ?? null,
    stopReason: record.stopReason ?? null,
  };
}

const execFileAsync = promisify(execFile);

const LINUX_MUTTER_PROBE_PY = `
import json, gi
gi.require_version('Gio', '2.0')
from gi.repository import Gio
bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
res = bus.call_sync('org.gnome.Mutter.DisplayConfig', '/org/gnome/Mutter/DisplayConfig', 'org.gnome.Mutter.DisplayConfig', 'GetCurrentState', None, None, Gio.DBusCallFlags.NONE, 1500, None).unpack()
_, monitors, logical_monitors, _ = res
out = []
for lm in logical_monitors:
    x, y, scale, _, primary, connectors, _ = lm
    conn = connectors[0][0] if connectors else ''
    w = h = None
    for m_info, modes, _ in monitors:
        if m_info[0] == conn:
            for mode in modes:
                if mode[6].get('is-current'):
                    w, h = int(mode[1]), int(mode[2])
                    break
    out.append({'deviceName': conn or f'Monitor {len(out)}', 'primary': bool(primary), 'left': int(x), 'top': int(y), 'width': w, 'height': h, 'scale': float(scale)})
out.sort(key=lambda m: (0 if m['primary'] else 1, m['left'], m['top']))
for i, m in enumerate(out):
    m['id'] = i
print(json.dumps(out))
`.trim();

async function probeLinuxMonitorsViaMutter(env = process.env) {
  try {
    const py = env.ECHOFLOW_PYTHON ?? '/usr/bin/python3';
    const { stdout } = await execFileAsync(py, ['-B', '-c', LINUX_MUTTER_PROBE_PY], { timeout: 2000 });
    const parsed = JSON.parse(stdout.trim() || '[]');
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

async function queryMonitorsViaMcp({ probe = false, env = process.env } = {}) {
  const fallback = [{ id: 0, primary: true, width: null, height: null, deviceName: 'Monitor 0 (padrão)' }];
  if (env.ECHOFLOW_APP_MONITORS_JSON) {
    try {
      const parsed = JSON.parse(env.ECHOFLOW_APP_MONITORS_JSON);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return { monitors: parsed, source: 'env' };
      }
    } catch {
      // Fall through to probe / MCP query.
    }
  }
  if (!probe && process.platform !== 'win32' && env.ECHOFLOW_APP_PROBE_MONITORS !== '1') {
    if (process.platform === 'linux') {
      const mutterMonitors = await probeLinuxMonitorsViaMutter(env);
      if (mutterMonitors) {
        return { monitors: mutterMonitors, source: 'mutter-dbus' };
      }
    }
    return {
      monitors: fallback,
      source: 'fallback',
      note: 'No Linux Wayland, clique em "Detectar monitores" para consultar list_monitors (pode pedir permissão do portal).',
    };
  }
  const client = new Client({ name: 'echoflow-app-monitors', version: '0.1.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [MCP_SERVER_ENTRY],
    env: { ...env, ECHOFLOW_DESKTOP: '1' },
    stderr: 'pipe',
  });
  let timeoutId;
  try {
    const queryPromise = (async () => {
      await client.connect(transport);
      await client.callTool({ name: 'desktop', arguments: { action: 'open' } });
      const res = await client.callTool({ name: 'desktop', arguments: { action: 'list_monitors' } });
      const textBlock = (res.content ?? []).find(c => c.type === 'text');
      const parsed = textBlock ? JSON.parse(textBlock.text) : {};
      const monitors = Array.isArray(parsed.monitors) && parsed.monitors.length > 0 ? parsed.monitors : fallback;
      return { monitors, source: 'mcp-list_monitors' };
    })();
    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = setTimeout(() => reject(new Error('list_monitors timed out')), 8000);
      timeoutId.unref?.();
    });
    return await Promise.race([queryPromise, timeoutPromise]);
  } catch (error) {
    return {
      monitors: fallback,
      source: 'fallback',
      note: `Usando monitor padrão (${String(error?.message ?? error)})`,
    };
  } finally {
    clearTimeout(timeoutId);
    await client.callTool({ name: 'desktop', arguments: { action: 'stop' } }).catch(() => {});
    await client.close().catch(() => {});
  }
}

async function defaultDesktopStop(run, baseEnv = process.env) {
  const client = new Client({ name: 'echoflow-app-stop', version: '0.1.0' });
  const env = { ...baseEnv, ECHOFLOW_DESKTOP: '1', ECHOFLOW_HARNESS: 'echoflow-app-stop' };
  if (run?.auditDir) env.ECHOFLOW_AUDIT_DIR = run.auditDir;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [MCP_SERVER_ENTRY],
    env,
    stderr: 'pipe',
  });
  let timeoutId;
  try {
    const stopPromise = (async () => {
      await client.connect(transport);
      const res = await client.callTool({ name: 'desktop', arguments: { action: 'stop' } });
      return { ok: !res.isError, called: true };
    })();
    const timeoutPromise = new Promise(resolveTimeout => {
      timeoutId = setTimeout(() => resolveTimeout({ ok: false, called: true, timedOut: true }), 5000);
      timeoutId.unref?.();
    });
    return await Promise.race([stopPromise, timeoutPromise]);
  } catch (error) {
    return { ok: false, called: true, error: String(error?.message ?? error) };
  } finally {
    clearTimeout(timeoutId);
    await client.close().catch(() => {});
  }
}

async function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error('Payload too large'), { statusCode: 413 });
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error('Invalid JSON body'), { statusCode: 400 });
  }
}

async function readRawBody(req, maxBytes = MAX_UPLOAD_BYTES) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) {
      throw Object.assign(new Error(`Arquivo excede o limite de ${Math.round(maxBytes / (1024 * 1024))} MB.`), { statusCode: 413 });
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function streamBodyToFile(req, destPath, maxBytes = MAX_VIDEO_UPLOAD_BYTES) {
  await mkdir(dirname(destPath), { recursive: true });
  let size = 0;
  const ws = createWriteStream(destPath);
  const cleanupPartial = async () => {
    try { ws.destroy(); } catch {}
    await rm(destPath, { force: true }).catch(() => {});
  };
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > maxBytes) {
        await cleanupPartial();
        throw Object.assign(new Error(`Vídeo excede o limite de ${Math.round(maxBytes / (1024 * 1024))} MB.`), { statusCode: 413 });
      }
      if (!ws.write(chunk)) {
        await once(ws, 'drain');
      }
    }
    await new Promise((resolveEnd, rejectEnd) => {
      ws.once('error', rejectEnd);
      ws.end(resolveEnd);
    });
    if (size === 0) {
      await rm(destPath, { force: true }).catch(() => {});
      throw Object.assign(new Error('O arquivo enviado está vazio.'), { statusCode: 400 });
    }
    return size;
  } catch (err) {
    await cleanupPartial();
    throw err;
  }
}

async function sendFileWithRange(req, res, filePath, contentType = 'application/octet-stream') {
  const info = await stat(filePath).catch(err => (err.code === 'ENOENT' ? null : Promise.reject(err)));
  if (!info || !info.isFile()) {
    return sendText(res, 404, 'File not found');
  }
  const total = info.size;
  const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range.trim() : '';
  const baseHeaders = {
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
  };

  if (rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader);
    if (!match) {
      res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }
    let start;
    let end;
    if (!match[1] && match[2]) {
      const suffix = Number.parseInt(match[2], 10);
      start = Math.max(0, total - suffix);
      end = total - 1;
    } else {
      start = Number.parseInt(match[1] || '0', 10);
      end = match[2] ? Math.min(total - 1, Number.parseInt(match[2], 10)) : total - 1;
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= total) {
      res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      ...baseHeaders,
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Content-Length': end - start + 1,
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    await new Promise((resolvePipe, rejectPipe) => {
      const rs = createReadStream(filePath, { start, end });
      rs.on('error', rejectPipe);
      res.on('close', () => rs.destroy());
      rs.on('end', resolvePipe);
      rs.pipe(res);
    });
    return;
  }

  res.writeHead(200, {
    ...baseHeaders,
    'Content-Length': total,
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  await new Promise((resolvePipe, rejectPipe) => {
    const rs = createReadStream(filePath);
    rs.on('error', rejectPipe);
    res.on('close', () => rs.destroy());
    rs.on('end', resolvePipe);
    rs.pipe(res);
  });
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendText(res, statusCode, text, contentType = 'text/plain; charset=utf-8') {
  const body = Buffer.from(text, 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': contentType,
    'Content-Length': body.length,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function writeSseEvent(res, event, data) {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

async function readAuditRecords(auditDir, mode) {
  const fileName = mode === 'browser' ? 'browser.jsonl' : 'desktop.jsonl';
  const filePath = resolve(auditDir, fileName);
  const raw = await readFile(filePath, 'utf8').catch(err => {
    if (err.code === 'ENOENT') return '';
    throw err;
  });
  if (!raw.trim()) return [];
  const lines = raw.split(/\r?\n/).filter(l => l.trim().length > 0);
  const records = [];
  for (const line of lines) {
    try {
      records.push(JSON.parse(line));
    } catch {
      // Incomplete trailing line while writer is flushing; ignore until complete.
    }
  }
  return records;
}

export function createAppServer(options = {}) {
  const token = options.token ?? process.env.ECHOFLOW_APP_TOKEN ?? randomBytes(24).toString('hex');
  const host = '127.0.0.1';
  const requestedPort = options.port ?? Number(process.env.ECHOFLOW_APP_PORT ?? 4320);
  const dataDir = defaultDataDir(REPO_ROOT);
  const runsDir = resolve(options.runsDir ?? process.env.ECHOFLOW_APP_RUNS_DIR ?? resolve(dataDir, 'app-runs'));
  const tasksDir = resolve(options.tasksDir ?? process.env.ECHOFLOW_TASKS_DIR ?? resolve(dataDir, 'tasks'));
  const contextVideosDir = resolve(options.contextVideosDir ?? resolve(dataDir, 'context-videos'));
  const memoriesDir = resolve(options.memoriesDir ?? defaultMemoriesDir(REPO_ROOT));
  const configPath = resolve(options.configPath ?? defaultConfigPath(REPO_ROOT));
  const secretsPath = resolve(options.secretsPath ?? resolve(dirname(configPath), APP_SECRETS_FILENAME));
  const listMonitorsFn = options.listMonitors ?? queryMonitorsViaMcp;
  const onDesktopStopFn = options.onDesktopStop ?? defaultDesktopStop;
  const harnessEnv = options.harnessEnv ?? {};
  const replayTaskFn = options.replayTask ?? replayTask;
  const runHarnessGoalFn = options.runHarnessGoal ?? runHarnessGoal;
  const analyzeVideoFn = options.analyzeVideoFile ?? analyzeVideoFile;
  const runVisionTurnFn = options.runVisionTurn;
  const preflightFn = options.preflight ?? runPreflight;
  const installToolFn = options.installTool ?? installLocalTool;
  const loginToolFn = options.loginTool ?? loginLocalTool;
  const enableGlobalSpaceFn = options.enableGlobalSpace ?? enableGlobalSpaceLinux;
  const runFastFn = options.runFast ?? runFast;
  const runOrchestratedFn = options.runOrchestrated ?? runOrchestrated;
  const toolsDir = defaultToolsDir(REPO_ROOT);
  const ownerPids = Array.isArray(options.ownerPids)
    ? options.ownerPids.filter(p => Number.isInteger(p) && p > 1 && p !== process.pid)
    : [];
  let windowPid = Number.isInteger(options.windowPid) && options.windowPid > 1 && options.windowPid !== process.pid
    ? options.windowPid
    : null;

  function buildOwnerPids() {
    const ids = new Set([process.pid]);
    for (const p of ownerPids) ids.add(p);
    if (Number.isInteger(windowPid) && windowPid > 1 && windowPid !== process.pid) ids.add(windowPid);
    return [...ids].join(',');
  }

  let savedConfig = {};
  let savedSecrets = {};
  if (!options.skipAutoEnv) {
    augmentProcessPath({ repoRoot: REPO_ROOT });
    savedConfig = loadAppConfig(configPath);
    savedSecrets = loadAppSecrets(secretsPath);
    if (savedConfig.extraPathDirs?.length) {
      augmentProcessPath({ repoRoot: REPO_ROOT, extraDirs: savedConfig.extraPathDirs });
    }
  }

  function effectiveEnv() {
    const env = { ...process.env };
    applyAppConfigToEnv(savedConfig, env);
    applyAppSecretsToEnv(savedSecrets, env);
    Object.assign(env, harnessEnv);
    return env;
  }

  // One warm agy ACP host per app instance, created on the first agy run and reused by every later one.
  let runStartPending = false;
  let acpHost = null;
  let acpRunSeq = 0;
  function sharedAcpHost() {
    if (acpHost) return acpHost;
    const env = effectiveEnv();
    if (env.ECHOFLOW_AGY_ACP === '0') return null;
    const bin = options.agyBin ?? env.ECHOFLOW_AGY_BIN ?? resolveHarnessBinary('agy', { env, toolsDir }).command;
    if (!supportsAgyAcp(bin, env)) return null;
    const HostClass = options.AcpHostClass ?? AgyAcpSessionHost;
    acpRunSeq = 0;
    acpHost = new HostClass({ bin, env });
    return acpHost;
  }

  const runs = new Map();
  const contextFiles = new Map();
  let runSeq = 0;
  let activeInstall = null;
  const screenRecorder = options.screenRecorder ?? createScreenRecorder({
    dataDir: options.recorderDataDir ?? dataDir,
    env: { ...process.env, ...harnessEnv },
    repoRoot: REPO_ROOT,
  });

  async function cleanupContextDoc(doc) {
    if (doc?.assetsDir) {
      await rm(doc.assetsDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function registerContextDoc(doc) {
    while (contextFiles.size >= 40) {
      const oldestKey = contextFiles.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = contextFiles.get(oldestKey);
      contextFiles.delete(oldestKey);
      await cleanupContextDoc(oldest);
    }
    contextFiles.set(doc.id, doc);
  }

  function serializeContextFile(doc, { includeText = false } = {}) {
    return {
      id: doc.id,
      filename: doc.filename,
      ext: doc.ext,
      kind: doc.kind,
      sizeBytes: doc.sizeBytes,
      originalChars: doc.originalChars,
      extractedChars: doc.extractedChars,
      truncated: Boolean(doc.truncated),
      pageCount: doc.pageCount ?? null,
      extractor: doc.extractor,
      suggestedTitle: doc.suggestedTitle,
      preview: doc.preview,
      uploadedAt: doc.uploadedAt,
      ...(doc.kind === 'video' ? {
        suggestedGoal: doc.suggestedGoal ?? '',
        suggestedCriterion: doc.suggestedCriterion ?? '',
        video: doc.video ?? null,
        analysis: doc.analysis ?? null,
        adaptiveSteps: doc.adaptiveSteps ?? [],
        videoUrl: `/api/context-files/${encodeURIComponent(doc.id)}/video`,
        storyboardUrl: doc.video?.storyboardFilename
          ? `/api/context-files/${encodeURIComponent(doc.id)}/assets/${encodeURIComponent(doc.video.storyboardFilename)}`
          : null,
      } : {}),
      ...(includeText ? { text: doc.text } : {}),
    };
  }

  function resolveContextFiles(rawIds) {
    if (!Array.isArray(rawIds) || rawIds.length === 0) return [];
    const seen = new Set();
    const docs = [];
    for (const rawId of rawIds) {
      const id = String(rawId ?? '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const doc = contextFiles.get(id);
      if (doc) {
        docs.push(doc);
        if (docs.length >= MAX_ATTACHED_DOCS) break;
      }
    }
    return docs;
  }

  function serializeRun(run) {
    return {
      id: run.id,
      kind: run.kind,
      status: run.status,
      goal: run.goal,
      criterion: run.criterion,
      harness: run.harness,
      mode: run.mode,
      monitor: run.monitor,
      profile: run.profile ?? null,
      acp: run.acp ?? null,
      taskId: run.taskId ?? null,
      fallback: run.fallback ?? null,
      auditDir: run.auditDir,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      exitCode: run.exitCode,
      error: run.error,
      stepsCount: run.steps.length,
      canSave: run.steps.length > 0 && run.status !== 'running',
      replayResult: run.replayResult ?? null,
      virtualMemories: Boolean(run.virtualMemories),
      virtualPlaybook: run.virtualPlaybook ?? null,
      referenceFiles: run.referenceFiles ?? [],
      activeRole: run.activeRole ?? null,
      team: run.team ?? null,
    };
  }

  function applyRunPlaybook(run, playbook, reSearchQuery = null) {
    if (!playbook || typeof playbook !== 'object') return;
    const prevReSearches = Array.isArray(run.virtualPlaybook?.reSearches) ? run.virtualPlaybook.reSearches : [];
    const nextReSearches = reSearchQuery ? [...prevReSearches, reSearchQuery].slice(-4) : prevReSearches;
    const merged = mergePlaybooks(run.virtualPlaybook, playbook);
    run.virtualPlaybook = {
      ...merged,
      ...(nextReSearches.length > 0 ? { reSearches: nextReSearches } : {}),
    };
    broadcast(run, 'playbook', run.virtualPlaybook);
    broadcast(run, 'status', serializeRun(run));
  }

  function broadcast(run, event, data) {
    for (const res of run.clients) {
      writeSseEvent(res, event, data);
    }
  }

  let preflightCache = null;
  let preflightInFlight = null;
  const PREFLIGHT_CACHE_TTL_MS = 30_000;

  function invalidatePreflightCache() {
    preflightCache = null;
  }

  async function getPreflightCached({ refresh = false } = {}) {
    if (!refresh && preflightCache && (Date.now() - preflightCache.at) < PREFLIGHT_CACHE_TTL_MS) {
      return preflightCache.data;
    }
    if (!refresh && preflightInFlight) {
      return preflightInFlight;
    }
    const promise = preflightFn({ repoRoot: REPO_ROOT, env: effectiveEnv(), configPath, secretsPath })
      .then(data => {
        preflightCache = { at: Date.now(), data };
        return data;
      })
      .finally(() => {
        if (preflightInFlight === promise) preflightInFlight = null;
      });
    preflightInFlight = promise;
    return promise;
  }

  async function syncRunAudit(run) {
    if (!run.auditDir || run.auditReading) return;
    run.auditReading = true;
    try {
      const fileName = run.mode === 'browser' ? 'browser.jsonl' : 'desktop.jsonl';
      const filePath = resolve(run.auditDir, fileName);
      const st = await stat(filePath).catch(err => (err.code === 'ENOENT' ? null : Promise.reject(err)));
      if (!st) return;
      if (st.size < run.auditByteOffset) {
        // File was truncated/rewritten; reset offset.
        run.auditByteOffset = 0;
        run.auditPartialLine = '';
      }
      if (st.size === run.auditByteOffset) return;
      const toRead = st.size - run.auditByteOffset;
      const fh = await open(filePath, 'r');
      let chunkText = '';
      try {
        const buf = Buffer.allocUnsafe(toRead);
        const { bytesRead } = await fh.read(buf, 0, toRead, run.auditByteOffset);
        run.auditByteOffset += bytesRead;
        chunkText = buf.subarray(0, bytesRead).toString('utf8');
      } finally {
        await fh.close().catch(() => {});
      }
      const combined = run.auditPartialLine + chunkText;
      const lines = combined.split(/\r?\n/);
      run.auditPartialLine = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        let rec;
        try {
          rec = JSON.parse(line);
        } catch {
          continue;
        }
        const idx = run.steps.length;
        const step = normalizeAuditLine(rec, idx, run.id);
        if (step) {
          run.steps.push(step);
          broadcast(run, 'step', step);
        }
      }
    } finally {
      run.auditReading = false;
    }
  }

  function ensureAuditWatcher(run) {
    if (run.pollTimer || !run.auditDir) return;
    const tick = () => {
      if (run.status === 'running' && !run.stopRequested && run.abortFile && existsSync(run.abortFile)) {
        void stopRun(run, { userSpaceAbort: true }).catch(() => {});
      }
      syncRunAudit(run).catch(() => {});
    };
    run.pollTimer = setInterval(tick, SSE_POLL_MS);
    run.pollTimer.unref?.();
    try {
      // Resolve Windows 8.3 short paths (e.g. PROFES~1) to canonical paths before fs.watch to avoid libuv fs-event.c assertion.
      const watchDir = typeof realpathSync.native === 'function'
        ? realpathSync.native(run.auditDir)
        : realpathSync(run.auditDir);
      run.fsWatcher = watch(watchDir, () => tick());
      run.fsWatcher.on('error', () => {});
    } catch {
      // Directory might not exist yet; poll timer will still pick up lines once created.
    }
  }

  function stopAuditWatcherIfIdle(run) {
    if (run.clients.size > 0 || run.status === 'running') return;
    if (run.pollTimer) {
      clearInterval(run.pollTimer);
      run.pollTimer = null;
    }
    if (run.fsWatcher) {
      run.fsWatcher.close();
      run.fsWatcher = null;
    }
  }

  function createRunRecord(meta) {
    const id = meta.id ?? `run-${Date.now()}-${++runSeq}`;
    const run = {
      id,
      kind: meta.kind ?? 'freeform',
      status: meta.status ?? 'running',
      goal: meta.goal ?? '',
      criterion: meta.criterion ?? '',
      harness: meta.harness ?? 'claude',
      mode: meta.mode ?? 'desktop',
      monitor: meta.monitor ?? 0,
      profile: meta.profile ?? null,
      acp: null,
      acpPromise: null,
      abortController: null,
      localPromise: null,
      taskId: meta.taskId ?? null,
      fallback: meta.fallback ?? null,
      outDir: meta.outDir ?? null,
      auditDir: meta.auditDir,
      abortFile: meta.abortFile ?? null,
      startedAt: meta.startedAt ?? new Date().toISOString(),
      finishedAt: meta.finishedAt ?? null,
      exitCode: meta.exitCode ?? null,
      error: meta.error ?? null,
      replayResult: meta.replayResult ?? null,
      virtualMemories: Boolean(meta.virtualMemories),
      virtualPlaybook: null,
      referenceFiles: Array.isArray(meta.referenceFiles) ? meta.referenceFiles : [],
      activeRole: null,
      team: meta.team ?? null,
      steps: [],
      logs: [],
      auditByteOffset: 0,
      auditPartialLine: '',
      auditReading: false,
      child: null,
      clients: new Set(),
      pollTimer: null,
      fsWatcher: null,
      stopRequested: false,
      stoppingPromise: null,
    };
    runs.set(id, run);
    return run;
  }

  async function listSavedTasks() {
    await mkdir(tasksDir, { recursive: true });
    const entries = await readdir(tasksDir, { withFileTypes: true });
    const tasks = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json') || entry.name.endsWith('.meta.json')) continue;
      const fullPath = resolve(tasksDir, entry.name);
      try {
        const raw = await readFile(fullPath, 'utf8');
        const parsed = JSON.parse(raw);
        const info = await stat(fullPath);
        const id = entry.name.replace(/\.json$/i, '');
        if (isAdaptiveVideoTask(parsed)) {
          validateAdaptiveVideoTask(parsed);
          const mutatingStepsCount = parsed.adaptiveSteps.filter(s => Boolean(s?.altersContent)).length;
          tasks.push({
            id,
            filename: entry.name,
            kind: 'adaptive_video',
            executionMode: 'adaptive',
            source: parsed.source || 'upload',
            name: parsed.name,
            goal: parsed.goal,
            tool: parsed.tool,
            stepsCount: parsed.adaptiveSteps.length,
            mutatingStepsCount,
            verification: null,
            durationSec: parsed.video?.durationSec ?? 0,
            apps: parsed.analysis?.apps ?? [],
            analysisSummary: parsed.analysis?.summary ?? '',
            videoUrl: `/api/tasks/${encodeURIComponent(id)}/video`,
            storyboardUrl: parsed.video?.storyboardFilename
              ? `/api/tasks/${encodeURIComponent(id)}/thumbnails/${encodeURIComponent(parsed.video.storyboardFilename)}`
              : null,
            done: parsed.done,
            history: parsed.history,
            updatedAt: info.mtime.toISOString(),
          });
          continue;
        }
        validateTask(parsed);
        const mutatingStepsCount = parsed.steps.filter(s => classifyStepMutation(s).altersContent).length;
        tasks.push({
          id,
          filename: entry.name,
          name: parsed.name,
          goal: parsed.goal,
          tool: parsed.tool,
          stepsCount: parsed.steps.length,
          mutatingStepsCount,
          verification: inspectTaskVerification(parsed),
          done: parsed.done,
          history: parsed.history,
          updatedAt: info.mtime.toISOString(),
        });
      } catch {
        // Ignore invalid or non-task JSON files in tasksDir.
      }
    }
    tasks.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return tasks;
  }

  async function loadSavedTask(rawId) {
    const id = sanitizeId(rawId);
    if (!id) throw Object.assign(new Error('Invalid task id'), { statusCode: 400 });
    const taskPath = resolve(tasksDir, `${id}.json`);
    const raw = await readFile(taskPath, 'utf8').catch(err => {
      if (err.code === 'ENOENT') throw Object.assign(new Error(`Task not found: ${id}`), { statusCode: 404 });
      throw err;
    });
    const parsed = JSON.parse(raw);
    const task = isAdaptiveVideoTask(parsed)
      ? validateAdaptiveVideoTask(parsed)
      : validateTask(parsed);
    return { id, taskPath, task };
  }

  async function buildTaskPreview(rawId) {
    const { id, task } = await loadSavedTask(rawId);
    const assetsDir = resolve(tasksDir, `${id}.assets`);

    if (isAdaptiveVideoTask(task)) {
      const steps = task.adaptiveSteps.map((step, index) => ({
        index,
        stepNumber: step.index ?? index + 1,
        action: 'adaptive',
        args: {
          action: 'adaptive',
          target: step.target,
          adaptationHint: step.adaptationHint,
          timestampSec: step.timestampSec ?? 0,
        },
        intent: step.intent,
        target: step.target,
        adaptationHint: step.adaptationHint,
        expectedOutcome: step.expectedOutcome,
        timestampSec: step.timestampSec ?? 0,
        expect: { adaptive: step.expectedOutcome },
        hasPrecondition: true,
        isPointStep: false,
        hasAnchor: true,
        altersContent: Boolean(step.altersContent),
        alterLabel: step.altersContent ? 'altera conteúdo' : null,
        alterReason: step.altersContent ? 'Pode modificar conteúdo na tela' : null,
        thumbnailUrl: step.keyframeFilename
          ? `/api/tasks/${encodeURIComponent(id)}/thumbnails/${encodeURIComponent(step.keyframeFilename)}`
          : null,
      }));
      return {
        id,
        kind: 'adaptive_video',
        executionMode: 'adaptive',
        source: task.source || 'upload',
        name: task.name,
        goal: task.goal,
        tool: task.tool,
        video: task.video,
        videoUrl: `/api/tasks/${encodeURIComponent(id)}/video`,
        storyboardUrl: task.video?.storyboardFilename
          ? `/api/tasks/${encodeURIComponent(id)}/thumbnails/${encodeURIComponent(task.video.storyboardFilename)}`
          : null,
        analysis: task.analysis,
        done: task.done,
        history: task.history,
        stepsCount: steps.length,
        mutatingStepsCount: steps.filter(s => s.altersContent).length,
        verification: null,
        canRepairVerification: false,
        requiresConfirmation: true,
        steps,
      };
    }

    let assetFiles = new Set();
    try {
      const files = await readdir(assetsDir);
      assetFiles = new Set(files.filter(f => Boolean(imageContentType(f))));
    } catch {
      // No recorded thumbnails sidecar directory.
    }

    const verification = inspectTaskVerification(task);
    const hasStepThumbnails = assetFiles.size > 0;
    let canRepairVerification = false;
    if (task.tool === 'desktop' && !verification.canReplayStrict && hasStepThumbnails) {
      const checkRepair = await repairTaskFromAssetsDir(task, assetsDir).catch(() => null);
      canRepairVerification = Boolean(checkRepair && (checkRepair.repairedSteps > 0 || checkRepair.updatedDoneHash));
    }

    const steps = task.steps.map((step, index) => {
      const mutation = classifyStepMutation(step);
      const prefix = `step-${String(index).padStart(3, '0')}`;
      const thumbName = ['png', 'jpg', 'jpeg'].map(ext => `${prefix}.${ext}`).find(name => assetFiles.has(name)) ?? null;
      const isPointStep = task.tool === 'desktop' && Boolean(pointOfStep(step.args));
      return {
        index,
        stepNumber: index + 1,
        action: step.args.action,
        args: step.args,
        expect: step.expect,
        hasPrecondition: Boolean(step.precondition),
        isPointStep,
        hasAnchor: Boolean(step.anchor),
        altersContent: mutation.altersContent,
        alterLabel: mutation.label,
        alterReason: mutation.reason,
        thumbnailUrl: thumbName
          ? `/api/tasks/${encodeURIComponent(id)}/thumbnails/${encodeURIComponent(thumbName)}`
          : null,
      };
    });

    const mutatingSteps = steps.filter(s => s.altersContent);
    return {
      id,
      name: task.name,
      goal: task.goal,
      tool: task.tool,
      start: task.start,
      done: task.done,
      history: task.history,
      stepsCount: steps.length,
      mutatingStepsCount: mutatingSteps.length,
      verification,
      canRepairVerification,
      requiresConfirmation: true,
      steps,
    };
  }

  function checkHarnessBinaryError(harness, runEnv) {
    if (!['claude', 'codex', 'agy'].includes(harness)) return null;
    try {
      const resolved = harness === 'claude'
        ? resolveClaudeBinary({ env: runEnv, toolsDir })
        : (harness === 'codex'
            ? resolveCodexBinary({ env: runEnv, toolsDir })
            : resolveAgyBinary({ env: runEnv, toolsDir }));
      const cmd = resolved.command;
      if ((cmd.includes('/') || cmd.includes('\\')) && !existsSync(cmd)) {
        throw new Error(`Executável não encontrado em ${cmd}`);
      }
      return null;
    } catch {
      return harness === 'claude'
        ? 'Claude Code (claude) não foi encontrado nesta máquina. Abra "Configurações" no topo para instalá-lo com 1 clique ou informar o caminho do executável.'
        : (harness === 'codex'
            ? 'Codex CLI (codex) não foi encontrado nesta máquina. Abra "Configurações" no topo para instalá-lo localmente ou informar o caminho do executável.'
            : 'Antigravity CLI (agy) não foi encontrado nesta máquina. Abra "Configurações" no topo para informar o caminho ou selecione outro motor.');
    }
  }

  function triggerAutoLearn(run) {
    if (run._autoLearnStarted || !memoriesDir) return;
    if (run.steps.length < 3 && (run.episodes?.length ?? 0) === 0) return;
    run._autoLearnStarted = true;
    void (async () => {
      try {
        const pf = await getPreflightCached({ refresh: false }).catch(() => ({}));
        const engine = run.harness === 'orchestrator'
          ? (run.team?.planner?.engine || pf.recommendedHarness)
          : (['claude', 'codex', 'agy', 'local', 'anthropic', 'openai'].includes(run.harness)
            ? run.harness
            : pf.recommendedHarness);
        if (!engine) return;
        const outDir = run.outDir ?? dirname(run.auditDir);
        const repRaw = await readFile(resolve(outDir, 'report.json'), 'utf8').catch(() => '');
        const rep = repRaw ? JSON.parse(repRaw) : null;
        const auditRecords = await readAuditRecords(run.auditDir, run.mode);
        await extractRunMemories({
          run,
          auditRecords,
          episodes: run.episodes ?? rep?.episodes ?? [],
          agentNotes: run.agentNotes ?? rep?.agentNotes ?? [],
          virtualPlaybook: run.virtualPlaybook ?? null,
          memoriesDir,
          engine,
          env: effectiveEnv(),
          toolsDir,
          acpHost: engine === 'agy' ? sharedAcpHost() : null,
          autoSave: true,
          ...(options.runTextTurn ? { runTextTurnFn: options.runTextTurn } : {}),
        });
      } catch {}
    })();
  }

  async function stopRun(run, { userSpaceAbort = false } = {}) {
    if (run.stoppingPromise) return run.stoppingPromise;
    run.stoppingPromise = (async () => {
      run.stopRequested = true;
      if (userSpaceAbort) {
        const msg = 'Controle interrompido pelo usuário (tecla Espaço).';
        if (!run.error) run.error = msg;
        const entry = { timestamp: new Date().toISOString(), stream: 'stderr', text: `${msg}\n` };
        run.logs.push(entry);
        if (run.logs.length > 200) run.logs.shift();
        broadcast(run, 'output', entry);
      }
      let processKilled = false;
      if (run.child?.pid) {
        const childRef = run.child;
        killProcessTree(childRef.pid, 'SIGTERM');
        await Promise.race([
          new Promise(r => childRef.once('close', r)),
          new Promise(r => setTimeout(r, 1200)),
        ]);
        if (childRef.exitCode === null) {
          killProcessTree(childRef.pid, 'SIGKILL');
        }
        processKilled = true;
      }
      if (run.abortController) {
        run.abortController.abort();
        processKilled = true;
      }
      if (run.replayPromise) {
        await Promise.race([run.replayPromise.catch(() => {}), new Promise(r => setTimeout(r, 5000))]);
      }
      if (run.localPromise) {
        await Promise.race([run.localPromise.catch(() => {}), new Promise(r => setTimeout(r, 3000))]);
      }
      if (run.acpPromise && acpHost) {
        // Cancel the ACP prompt; if the agent ignores it, kill the warm host (recreated lazily next run).
        acpHost.cancelAll();
        const settled = await Promise.race([run.acpPromise.then(() => true, () => true), new Promise(r => setTimeout(() => r(false), 5000))]);
        if (!settled) {
          const host = acpHost;
          acpHost = null;
          await host.close().catch(() => {});
        }
        processKilled = true;
      }
      let desktopStop = { ok: true, called: false };
      if (run.mode === 'desktop') {
        desktopStop = await onDesktopStopFn(run, effectiveEnv());
      }
      run.status = 'stopped';
      run.finishedAt = run.finishedAt ?? new Date().toISOString();
      await syncRunAudit(run).catch(() => {});
      broadcast(run, 'status', serializeRun(run));
      broadcast(run, 'done', serializeRun(run));
      stopAuditWatcherIfIdle(run);
      triggerAutoLearn(run);
      return { ok: true, id: run.id, status: run.status, abortedByUser: userSpaceAbort, processKilled, desktopStop };
    })();
    return run.stoppingPromise;
  }

  async function resolveAnalysisEngine(requestedHarness) {
    const clean = String(requestedHarness ?? '').trim();
    if (['claude', 'codex', 'agy', 'local', 'anthropic', 'openai'].includes(clean)) {
      return clean;
    }
    const pf = await getPreflightCached({ refresh: false }).catch(() => null);
    if (clean === 'orchestrator' && pf) {
      const team = buildOrchestratorTeam(pf, { mode: 'desktop', env: effectiveEnv() });
      return team.planner?.engine || team.harnessFallback || pf.recommendedHarness || '';
    }
    return pf?.recommendedHarness || '';
  }

  async function ingestVideoIntoContext({
    sourcePath,
    moveSource = false,
    originalFilename,
    sizeBytes = null,
    userGoal = '',
    harness = '',
    recorded = false,
    runEnv = effectiveEnv(),
  }) {
    const cleanName = sanitizeVideoFilename(originalFilename || basename(sourcePath));
    const ext = extname(cleanName).toLowerCase() || extname(sourcePath).toLowerCase() || '.mp4';
    const docId = `ctx-${Date.now()}-${randomBytes(4).toString('hex')}`;
    const assetsDir = resolve(contextVideosDir, docId);
    const storedVideoPath = resolve(assetsDir, `source${ext}`);
    await mkdir(assetsDir, { recursive: true });

    try {
      if (resolve(sourcePath) !== storedVideoPath) {
        if (moveSource) {
          await rename(sourcePath, storedVideoPath).catch(async () => {
            await copyFile(sourcePath, storedVideoPath);
            await rm(sourcePath, { force: true }).catch(() => {});
          });
        } else {
          await copyFile(sourcePath, storedVideoPath);
        }
      }
      const engine = await resolveAnalysisEngine(harness);
      const analyzed = await analyzeVideoFn({
        videoPath: storedVideoPath,
        originalFilename: cleanName,
        sizeBytes,
        assetsDir,
        userGoal,
        recorded,
        engine,
        env: runEnv,
        toolsDir,
        acpHost: engine === 'agy' ? sharedAcpHost() : null,
        ...(runVisionTurnFn ? { runVisionTurnFn } : {}),
        ...(options.videoExecFile ? { execFileFn: options.videoExecFile } : {}),
      });
      const doc = {
        id: docId,
        uploadedAt: new Date().toISOString(),
        videoPath: storedVideoPath,
        assetsDir,
        ...analyzed,
      };
      await registerContextDoc(doc);
      return doc;
    } catch (err) {
      await rm(assetsDir, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
  }

  async function startFreeformExecution({
    idPrefix = 'run',
    kind = 'freeform',
    taskId = null,
    goal,
    criterion,
    requestedHarness,
    harness,
    orchestratorTeam = null,
    mode = 'desktop',
    monitor = 0,
    profile = null,
    timeoutMs = 1_800_000,
    proportionalSteps = 600,
    unlimitedTime = false,
    virtualMemories = false,
    allowExecutor = true,
    fixtureUrl = '',
    adaptedPrompt = '',
    stepsPlan = [],
    memoriesContext = '',
    referenceContext = '',
    referenceFiles = [],
    runEnv,
  }) {
    if (screenRecorder.getStatus().recording) {
      throw Object.assign(new Error('Há uma gravação de tela ativa. Pare ou descarte a gravação antes de iniciar uma tarefa.'), { statusCode: 409 });
    }
    const existingActive = [...runs.values()].find(r => r.status === 'running');
    if (runStartPending || existingActive) {
      const err = Object.assign(
        new Error(
          existingActive
            ? `Já existe uma execução ativa (${existingActive.id}). Pare-a antes de iniciar outra.`
            : 'Já existe uma execução sendo iniciada. Aguarde um instante.',
        ),
        { statusCode: 409 },
      );
      if (existingActive) err.activeRunId = existingActive.id;
      throw err;
    }

    const isOrchestratedInProcess = harness === 'orchestrator';
    const isDirectFast = harness === 'local' || harness === 'anthropic' || harness === 'openai';
    if (!options.runFast && !isOrchestratedInProcess) {
      if (harness === 'anthropic' && !runEnv.ANTHROPIC_API_KEY) {
        throw Object.assign(new Error('Chave ANTHROPIC_API_KEY não configurada. Abra "Configurações" e salve sua chave de API.'), { statusCode: 400 });
      }
      if (harness === 'openai' && !runEnv.OPENAI_API_KEY) {
        throw Object.assign(new Error('Chave OPENAI_API_KEY não configurada. Abra "Configurações" e salve sua chave de API.'), { statusCode: 400 });
      }
    }
    const usesDefaultRunner = !options.runHarnessGoal && !options.AcpHostClass && !options.agyBin && !isOrchestratedInProcess;
    if (usesDefaultRunner) {
      const binErr = checkHarnessBinaryError(harness, runEnv);
      if (binErr) throw Object.assign(new Error(binErr), { statusCode: 400 });
    }

    const host = harness === 'agy' ? sharedAcpHost() : null;
    const id = `${idPrefix}-${Date.now()}-${++runSeq}`;
    const outDir = resolve(runsDir, id);
    const auditDir = resolve(outDir, mode);
    const abortFile = resolve(outDir, 'user-abort.flag');
    runStartPending = true;
    let run;
    try {
      await mkdir(auditDir, { recursive: true });
      run = createRunRecord({
        id,
        kind,
        status: 'running',
        goal,
        criterion,
        harness: requestedHarness,
        mode,
        monitor: mode === 'desktop' && Number.isInteger(monitor) && monitor >= 0 ? monitor : 0,
        profile,
        taskId,
        team: orchestratorTeam,
        virtualMemories,
        referenceFiles,
        outDir,
        auditDir,
        abortFile,
      });
    } finally {
      runStartPending = false;
    }

    const childRuntimeEnv = {
      ...runEnv,
      ECHOFLOW_OWNER_PIDS: buildOwnerPids(),
      ECHOFLOW_ABORT_FILE: abortFile,
      ECHOFLOW_SESSION_MS: runEnv.ECHOFLOW_SESSION_MS || String(timeoutMs),
      ECHOFLOW_MAX_STEPS: runEnv.ECHOFLOW_MAX_STEPS || String(proportionalSteps),
    };

    const cliArgs = [
      HARNESS_RUN_SCRIPT,
      '--harness', harness,
      '--mode', mode,
      '--goal', goal,
      '--criterion', criterion,
      '--out-dir', outDir,
      '--audit-dir', auditDir,
      '--timeout-ms', String(timeoutMs),
    ];
    if (adaptedPrompt) {
      const adaptedFile = resolve(outDir, 'adapted-prompt.txt');
      await writeFile(adaptedFile, adaptedPrompt, 'utf8');
      cliArgs.push('--adapted-prompt-file', adaptedFile);
    }
    if (memoriesContext) {
      const memoriesFile = resolve(outDir, 'memories.txt');
      await writeFile(memoriesFile, memoriesContext, 'utf8');
      cliArgs.push('--memories-file', memoriesFile);
    }
    if (referenceContext) {
      const contextFile = resolve(outDir, 'reference-context.txt');
      await writeFile(contextFile, referenceContext, 'utf8');
      cliArgs.push('--context-file', contextFile);
    }
    if (mode === 'desktop') cliArgs.push('--monitor', String(run.monitor));
    if (fixtureUrl) cliArgs.push('--fixture-url', fixtureUrl);
    if (profile) cliArgs.push('--profile', profile);
    if (allowExecutor && mode === 'desktop') cliArgs.push('--allow-executor');
    if (virtualMemories) {
      cliArgs.push('--virtual-memories');
      childRuntimeEnv.ECHOFLOW_EMIT_PLAYBOOK_EVENTS = '1';
    }

    const finishRun = async (code, error, explicitStatus = null) => {
      run.exitCode = code;
      run.child = null;
      if (error && !run.error) run.error = error;
      await syncRunAudit(run).catch(() => {});
      if (!run.stopRequested) {
        run.status = explicitStatus || (code === 0 ? 'completed' : 'failed');
        if (code !== 0 && !run.error) {
          const reportRaw = await readFile(resolve(outDir, 'report.json'), 'utf8').catch(() => '');
          if (reportRaw) {
            try {
              const rep = JSON.parse(reportRaw);
              if (Array.isArray(rep?.episodes) && !run.episodes) run.episodes = rep.episodes;
              if (Array.isArray(rep?.agentNotes) && !run.agentNotes) run.agentNotes = rep.agentNotes;
              if (rep?.error) run.error = String(rep.error);
              else if (rep?.timedOut) {
                run.error = timeoutMs > 0
                  ? `Tempo limite de ${Math.round(timeoutMs / 60000)} min excedido (timedOut).`
                  : 'Tempo limite excedido (timedOut).';
              }
            } catch {}
          }
          if (!run.error) {
            run.error = `Harness encerrou com código ${code}`;
          }
        }
        run.finishedAt = run.finishedAt ?? new Date().toISOString();
        broadcast(run, 'status', serializeRun(run));
        broadcast(run, 'done', serializeRun(run));
        triggerAutoLearn(run);
      }
      stopAuditWatcherIfIdle(run);
    };

    const pushRunLog = (stream, chunk) => {
      const text = String(chunk);
      const entry = { timestamp: new Date().toISOString(), stream, text };
      run.logs.push(entry);
      if (run.logs.length > 200) run.logs.shift();
      broadcast(run, 'output', entry);
    };

    if (isOrchestratedInProcess || isDirectFast) {
      const controller = new AbortController();
      run.abortController = controller;
      ensureAuditWatcher(run);
      const usesCustomOrchestrator = isOrchestratedInProcess && Boolean(options.runOrchestrated);
      const usesCustomFast = isDirectFast && Boolean(options.runFast);
      const desktop = (usesCustomOrchestrator || usesCustomFast)
        ? undefined
        : new DesktopSession(
            undefined,
            undefined,
            {
              steps: unlimitedTime ? Number.POSITIVE_INFINITY : proportionalSteps,
              sessionMs: unlimitedTime ? Number.POSITIVE_INFINITY : timeoutMs,
              requestMs: 55_000,
            },
            auditDir,
            isOrchestratedInProcess ? 'orchestrator' : `fast-${harness}`,
            undefined,
            childRuntimeEnv,
          );
      const runner = isOrchestratedInProcess ? runOrchestratedFn : runFastFn;
      run.localPromise = runner({
        goal,
        criterion,
        adaptedPrompt,
        stepsPlan: Array.isArray(stepsPlan) ? stepsPlan : [],
        memoriesContext,
        referenceContext,
        virtualMemories,
        ...(isOrchestratedInProcess ? {
          team: orchestratorTeam,
          toolsDir,
          acpHost: orchestratorTeam?.escalator?.engine === 'agy' || orchestratorTeam?.judge?.engine === 'agy' ? sharedAcpHost() : null,
          onRole: info => {
            run.activeRole = info;
            broadcast(run, 'role', info);
          },
        } : {
          motor: harness,
        }),
        timeoutMs,
        maxSteps: unlimitedTime ? 0 : Math.max(40, Math.min(200, Math.round((timeoutMs / 60_000) * 4))),
        profile: profile ?? 'balanced',
        monitor: run.monitor,
        env: childRuntimeEnv,
        signal: controller.signal,
        ...(desktop ? { desktop } : {}),
        log: evt => {
          if ((evt?.type === 'virtual-memories' || evt?.type === 'virtual-research') && evt.playbook) {
            applyRunPlaybook(run, evt.playbook, evt.type === 'virtual-research' ? evt.query : null);
          }
          pushRunLog('stdout', JSON.stringify(evt) + '\n');
        },
      }).then(async result => {
        pushRunLog('stdout', JSON.stringify(result) + '\n');
        const ok = result?.status === 'completed';
        const explicitStatus = result?.status === 'unverified' ? 'unverified' : null;
        const errMsg = ok ? null : (result?.summary || `Motor ${harness} encerrou com status: ${result?.status ?? 'failed'}`);
        await finishRun(ok ? 0 : 1, errMsg, explicitStatus);
      }, async err => {
        const msg = String(err?.message ?? err);
        pushRunLog('stderr', msg + '\n');
        await finishRun(1, msg);
      });
      return run;
    }

    if (host) {
      const warm = host.running;
      acpRunSeq += 1;
      const acpServerName = acpRunSeq === 1 ? ACP_SERVER_NAME : `${ACP_SERVER_NAME}-${acpRunSeq}`;
      run.acp = { warm, serverName: acpServerName };
      ensureAuditWatcher(run);
      run.acpPromise = runHarnessGoalFn({
        harness, mode, goal, criterion, adaptedPrompt, memoriesContext, referenceContext, timeoutMs, outDir, auditDir,
        env: {
          ECHOFLOW_OWNER_PIDS: childRuntimeEnv.ECHOFLOW_OWNER_PIDS,
          ECHOFLOW_ABORT_FILE: abortFile,
        },
        ...(mode === 'desktop' ? { monitor: run.monitor } : {}),
        ...(fixtureUrl ? { fixtureUrl } : {}),
        ...(profile ? { profile } : {}),
        ...(allowExecutor && mode === 'desktop' ? { allowExecutor: true } : { allowExecutor: false }),
        ...(virtualMemories ? { virtualMemories: true } : {}),
        onPlaybook: pb => applyRunPlaybook(run, pb),
        acpHost: host,
        acpServerName,
      }).then(async report => {
        run.acp = { warm, ...(report.acp ?? {}) };
        pushRunLog('stdout', JSON.stringify(report) + '\n');
        if (report.error && !report.acp?.sessionId && acpHost === host) {
          acpHost = null;
          await host.close?.().catch(() => {});
        }
        const failed = report.error || report.timedOut || (report.exitCode !== 0 && report.exitCode !== null);
        await finishRun(failed ? (report.exitCode || 1) : 0, report.error ?? null);
      }, async err => {
        if (acpHost === host) {
          acpHost = null;
          await host.close?.().catch(() => {});
        }
        await finishRun(1, String(err?.message ?? err));
      });
      return run;
    }

    const child = spawn(process.execPath, cliArgs, {
      cwd: REPO_ROOT,
      env: childRuntimeEnv,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    run.child = child;
    ensureAuditWatcher(run);

    let cliStdoutLineBuf = '';
    child.stdout.on('data', chunk => {
      pushRunLog('stdout', chunk);
      if (!virtualMemories) return;
      cliStdoutLineBuf += String(chunk);
      const lines = cliStdoutLineBuf.split('\n');
      cliStdoutLineBuf = lines.pop() ?? '';
      for (const ln of lines) {
        const t = ln.trim();
        if (!t.startsWith('{') || !t.includes('__echoflowPlaybook')) continue;
        try {
          const parsed = JSON.parse(t);
          if (parsed?.__echoflowPlaybook) applyRunPlaybook(run, parsed.__echoflowPlaybook);
        } catch {}
      }
    });
    child.stderr.on('data', chunk => pushRunLog('stderr', chunk));
    child.on('error', err => {
      run.error = String(err?.message ?? err);
    });
    child.on('close', code => finishRun(code));
    return run;
  }

  async function handleRequest(req, res) {
    // 1. Strict loopback Host check (anti-DNS-rebinding) on EVERY request.
    if (!isLoopbackHost(req.headers.host)) {
      return sendText(res, 403, 'Forbidden: non-loopback Host header');
    }
    // 2. Origin check on mutating requests.
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method ?? 'GET') && !isLoopbackOrigin(req.headers.origin)) {
      return sendText(res, 403, 'Forbidden: non-loopback Origin header');
    }

    const urlObj = new URL(req.url ?? '/', `http://${req.headers.host}`);
    const pathname = urlObj.pathname;

    // 3. Token verification on EVERY request (including static assets, API, SSE, screenshots).
    const providedToken = extractRequestToken(req, urlObj);
    if (!safeTokenMatch(token, providedToken)) {
      if (pathname.startsWith('/api/')) {
        return sendJson(res, 401, { error: 'Token ausente ou inválido.' });
      }
      return sendText(res, 401, 'Unauthorized: missing or invalid token');
    }

    // Static assets (HTML/CSS/JS/SVG/PNG)
    if (req.method === 'GET' && pathname === '/') {
      const html = await readFile(resolve(APP_DIR, 'index.html'), 'utf8');
      const tok = encodeURIComponent(token);
      const tokenized = html
        .replace('href="./favicon.svg"', `href="/favicon.svg?token=${tok}"`)
        .replace('src="./backdrop.svg"', `src="/backdrop.svg?token=${tok}"`)
        .replace('src="./icon.png"', `src="/icon.png?token=${tok}"`)
        .replace('href="./styles.css"', `href="/styles.css?token=${tok}"`)
        .replace('src="./app.js"', `src="/app.js?token=${tok}"`);
      return sendText(res, 200, tokenized, 'text/html; charset=utf-8');
    }
    if (req.method === 'GET' && pathname === '/favicon.svg') {
      const svg = await readFile(resolve(APP_DIR, 'icon.svg'), 'utf8');
      return sendText(res, 200, svg, 'image/svg+xml; charset=utf-8');
    }
    if (req.method === 'GET' && pathname === '/backdrop.svg') {
      const svg = await readFile(resolve(APP_DIR, 'backdrop.svg'), 'utf8');
      return sendText(res, 200, svg, 'image/svg+xml; charset=utf-8');
    }
    if (req.method === 'GET' && pathname === '/icon.png') {
      const png = await readFile(resolve(APP_DIR, 'icon.png'));
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': png.length,
        'Cache-Control': 'no-store',
      });
      res.end(png);
      return;
    }
    if (req.method === 'GET' && pathname === '/styles.css') {
      const css = await readFile(resolve(APP_DIR, 'styles.css'), 'utf8');
      return sendText(res, 200, css, 'text/css; charset=utf-8');
    }
    if (req.method === 'GET' && pathname === '/app.js') {
      const js = await readFile(resolve(APP_DIR, 'app.js'), 'utf8');
      return sendText(res, 200, js, 'application/javascript; charset=utf-8');
    }

    // API routes
    if (req.method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, {
        ok: true,
        platform: process.platform,
        node: process.version,
        activeRunId: [...runs.values()].find(r => r.status === 'running')?.id ?? null,
      });
    }

    if (req.method === 'GET' && pathname === '/api/preflight') {
      const refresh = urlObj.searchParams.get('refresh') === '1';
      const result = await getPreflightCached({ refresh });
      return sendJson(res, 200, {
        ...result,
        orchestratorTeam: buildOrchestratorTeam(result, { env: effectiveEnv() }),
      });
    }

    if (req.method === 'POST' && pathname === '/api/preflight/config') {
      const body = await readJsonBody(req);
      const patch = {};
      for (const field of ['claudeBin', 'codexBin', 'codexModel', 'agyBin', 'ollamaUrl', 'localVlmModel', 'cloudBaseUrl', 'cloudModel', 'anthropicModel']) {
        if (field in body) patch[field] = typeof body[field] === 'string' ? body[field].trim() : '';
      }
      const secretPatch = {};
      for (const field of ['anthropicApiKey', 'openaiApiKey']) {
        if (field in body && body[field] !== undefined) {
          secretPatch[field] = typeof body[field] === 'string' ? body[field].trim() : '';
        }
      }
      if (patch.claudeBin && !existsSync(patch.claudeBin)) {
        return sendJson(res, 400, { error: `Caminho do Claude Code não encontrado: ${patch.claudeBin}` });
      }
      if (patch.codexBin && !existsSync(patch.codexBin)) {
        return sendJson(res, 400, { error: `Caminho do Codex CLI não encontrado: ${patch.codexBin}` });
      }
      if (patch.agyBin && !existsSync(patch.agyBin)) {
        return sendJson(res, 400, { error: `Caminho do Antigravity CLI (agy) não encontrado: ${patch.agyBin}` });
      }
      for (const [urlField, label] of [['ollamaUrl', 'Ollama'], ['cloudBaseUrl', 'Base URL OpenAI-compatível']]) {
        if (patch[urlField]) {
          let parsed;
          try {
            parsed = new URL(patch[urlField]);
          } catch {
            parsed = null;
          }
          if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) {
            return sendJson(res, 400, { error: `URL do ${label} inválida. Use http:// ou https://.` });
          }
        }
      }
      const prevAgy = savedConfig.agyBin;
      savedConfig = await saveAppConfig(configPath, patch);
      if (Object.keys(secretPatch).length > 0) {
        savedSecrets = await saveAppSecrets(secretsPath, secretPatch);
      }
      if (!options.skipAutoEnv && options.configPath === undefined) {
        applyAppConfigToEnv(savedConfig, process.env, { clearUnset: true });
        applyAppSecretsToEnv(savedSecrets, process.env, { clearUnset: true, overwrite: true });
      }
      if ('agyBin' in patch && patch.agyBin !== prevAgy && acpHost) {
        const oldHost = acpHost;
        acpHost = null;
        await oldHost.close().catch(() => {});
      }
      invalidatePreflightCache();
      const preflight = await getPreflightCached({ refresh: true });
      return sendJson(res, 200, {
        ok: true,
        config: savedConfig,
        secrets: summarizeSecrets(savedSecrets, effectiveEnv()),
        preflight,
      });
    }

    if (req.method === 'POST' && pathname === '/api/preflight/install') {
      const body = await readJsonBody(req);
      const target = body?.target;
      if (target !== 'claude' && target !== 'codex' && target !== 'chromium') {
        return sendJson(res, 400, { error: 'Alvo inválido. Use "claude", "codex" ou "chromium".' });
      }
      if (activeInstall) {
        return sendJson(res, 409, { error: `Já existe uma operação em andamento (${activeInstall}).` });
      }
      activeInstall = target;
      try {
        const result = await installToolFn({ target, repoRoot: REPO_ROOT, env: effectiveEnv() });
        if (!options.skipAutoEnv) {
          augmentProcessPath({ repoRoot: REPO_ROOT, extraDirs: savedConfig.extraPathDirs ?? [] });
        }
        invalidatePreflightCache();
      const preflight = await getPreflightCached({ refresh: true });
        return sendJson(res, 200, { ...result, preflight });
      } finally {
        activeInstall = null;
      }
    }

    if (req.method === 'POST' && pathname === '/api/preflight/login') {
      const body = await readJsonBody(req);
      const target = body?.target ?? 'claude';
      if (target !== 'claude' && target !== 'codex') {
        return sendJson(res, 400, { error: 'Login via navegador disponível apenas para "claude" ou "codex".' });
      }
      if (activeInstall) {
        return sendJson(res, 409, { error: `Já existe uma operação em andamento (${activeInstall}).` });
      }
      activeInstall = `${target}-login`;
      try {
        const result = await loginToolFn({ target, repoRoot: REPO_ROOT, env: effectiveEnv() });
        invalidatePreflightCache();
      const preflight = await getPreflightCached({ refresh: true });
        return sendJson(res, 200, { ...result, preflight });
      } finally {
        activeInstall = null;
      }
    }

    if (req.method === 'POST' && pathname === '/api/preflight/enable-global-space') {
      if (activeInstall) {
        return sendJson(res, 409, { error: `Já existe uma operação em andamento (${activeInstall}).` });
      }
      activeInstall = 'global-space';
      try {
        const result = await enableGlobalSpaceFn();
        invalidatePreflightCache();
        const preflight = await getPreflightCached({ refresh: true });
        return sendJson(res, 200, { ...result, preflight });
      } finally {
        activeInstall = null;
      }
    }

    if (req.method === 'POST' && pathname === '/api/preflight/reset-permissions') {
      const env = effectiveEnv();
      const portalTokenPath = env.ECHOFLOW_PORTAL_TOKEN_FILE?.trim()
        || resolve(homedir(), '.config', 'echoflow', 'portal-restore-token');
      const recorderTokenPath = env.ECHOFLOW_RECORDER_TOKEN_FILE?.trim()
        || resolve(homedir(), '.config', 'echoflow', 'recorder-restore-token');
      const cleared = [];
      for (const tokenPath of [portalTokenPath, recorderTokenPath]) {
        const existed = existsSync(tokenPath);
        await rm(tokenPath, { force: true }).catch(() => {});
        if (existed) cleared.push(basename(tokenPath));
      }
      invalidatePreflightCache();
      const preflight = await getPreflightCached({ refresh: true }).catch(() => null);
      return sendJson(res, 200, {
        ok: true,
        cleared,
        message: 'Permissões de tela reiniciadas. Na próxima execução ou gravação (REC), o sistema exibirá novamente o diálogo para autorizar tela, mouse e teclado.',
        ...(preflight ? { preflight } : {}),
      });
    }

    if (req.method === 'POST' && pathname === '/api/preflight/ai-assist') {
      const body = await readJsonBody(req);
      const pf = await getPreflightCached({ refresh: false });
      const sourceEngine = typeof body.sourceEngine === 'string' && body.sourceEngine.trim()
        ? body.sourceEngine.trim()
        : pf.recommendedHarness;
      const result = await diagnoseSetupWithAi({
        sourceEngine,
        preflight: pf,
        env: effectiveEnv(),
        toolsDir,
        acpHost: sourceEngine === 'agy' ? sharedAcpHost() : null,
        ...(options.runTextTurn ? { runTextTurnFn: options.runTextTurn } : {}),
      });
      return sendJson(res, 200, result);
    }

    if (req.method === 'POST' && pathname === '/api/preflight/ai-apply') {
      const body = await readJsonBody(req);
      const action = String(body.action ?? '').trim();
      const target = String(body.target ?? '').trim();
      const params = body.params && typeof body.params === 'object' ? body.params : {};
      if (activeInstall) {
        return sendJson(res, 409, { error: `Já existe uma operação em andamento (${activeInstall}).` });
      }
      activeInstall = `setup-${action}`;
      try {
        const result = await applySetupAction({
          action,
          target,
          params,
          repoRoot: REPO_ROOT,
          env: effectiveEnv(),
          configPath,
          installToolFn,
          loginToolFn,
          enableGlobalSpaceFn,
          acpHost: target === 'agy' ? sharedAcpHost() : null,
          ...(options.runTextTurn ? { runTextTurnFn: options.runTextTurn } : {}),
        });
        if (!options.skipAutoEnv && options.configPath === undefined) {
          savedConfig = loadAppConfig(configPath);
          applyAppConfigToEnv(savedConfig, process.env, { clearUnset: true });
        }
        invalidatePreflightCache();
        const preflight = await getPreflightCached({ refresh: true });
        return sendJson(res, 200, { ...result, preflight });
      } finally {
        activeInstall = null;
      }
    }

    if (req.method === 'GET' && pathname === '/api/monitors') {
      const probe = urlObj.searchParams.get('probe') === '1';
      const result = await listMonitorsFn({ probe, env: effectiveEnv() });
      return sendJson(res, 200, result);
    }

    if (req.method === 'POST' && pathname === '/api/criterion/propose') {
      const body = await readJsonBody(req);
      const proposal = proposeGoalCriterion({
        goal: body.goal,
        mode: body.mode === 'browser' ? 'browser' : 'desktop',
        monitor: Number.isInteger(body.monitor) ? body.monitor : Number.parseInt(String(body.monitor ?? '0'), 10) || 0,
      });
      return sendJson(res, 200, proposal);
    }

    if (req.method === 'POST' && pathname === '/api/plan/prepare') {
      const body = await readJsonBody(req);
      const mode = body.mode === 'browser' ? 'browser' : 'desktop';
      const monitor = Number.isInteger(body.monitor) ? body.monitor : Number.parseInt(String(body.monitor ?? '0'), 10) || 0;
      const requestedHarness = ['claude', 'codex', 'agy', 'local', 'anthropic', 'openai', 'orchestrator'].includes(body.harness)
        ? body.harness
        : 'codex';
      let team = null;
      let harness = requestedHarness;
      if (requestedHarness === 'orchestrator') {
        const pf = await getPreflightCached({ refresh: false }).catch(() => null);
        team = buildOrchestratorTeam(pf ?? {}, { mode, env: effectiveEnv() });
        harness = team.planner?.engine || team.harnessFallback || 'codex';
      }
      const requestedProfile = typeof body.profile === 'string' ? body.profile.trim() : 'balanced';
      const profile = requestedProfile === 'auto'
        ? resolveAutoProfile(body.goal, mode)
        : (PROFILE_NAMES.includes(requestedProfile) ? requestedProfile : 'balanced');
      const heuristicProposal = proposeGoalCriterion({ goal: body.goal, mode, monitor });
      const referenceDocs = resolveContextFiles(body.contextFileIds);
      const plan = await prepareTaskPlan({
        goal: heuristicProposal.goal,
        harness,
        mode,
        monitor,
        profile,
        heuristicProposal,
        memoriesDir,
        referenceDocs,
        env: effectiveEnv(),
        toolsDir,
        acpHost: harness === 'agy' ? sharedAcpHost() : null,
        currentAdaptedPrompt: typeof body.currentAdaptedPrompt === 'string' ? body.currentAdaptedPrompt : '',
        feedback: typeof body.feedback === 'string' ? body.feedback : '',
        ...(options.runTextTurn ? { runTextTurnFn: options.runTextTurn } : {}),
      });
      return sendJson(res, 200, { ...plan, resolvedProfile: profile, ...(team ? { team } : {}) });
    }

    if (req.method === 'GET' && pathname === '/api/runs') {
      return sendJson(res, 200, {
        runs: [...runs.values()].map(serializeRun).reverse(),
      });
    }

    if (req.method === 'POST' && pathname === '/api/runs') {
      const body = await readJsonBody(req);
      const goal = String(body.goal ?? '').trim();
      const rawCriterion = String(body.criterion ?? '').trim();
      const requestedHarness = ['claude', 'codex', 'agy', 'local', 'anthropic', 'openai', 'orchestrator'].includes(body.harness) ? body.harness : null;
      const mode = body.mode === 'browser' ? 'browser' : (body.mode === 'desktop' ? 'desktop' : null);
      const monitor = Number.isInteger(body.monitor) ? body.monitor : Number.parseInt(String(body.monitor ?? '0'), 10);
      const rawTimeout = body.timeoutMs;
      const parsedTimeout = rawTimeout === undefined || rawTimeout === null || rawTimeout === ''
        ? 1_800_000
        : Number.parseInt(String(rawTimeout), 10);
      const unlimitedTime = Number.isFinite(parsedTimeout) && parsedTimeout === 0;
      const timeoutMs = unlimitedTime
        ? 0
        : (Number.isFinite(parsedTimeout) ? Math.max(60_000, Math.min(7_200_000, parsedTimeout)) : 1_800_000);
      const proportionalSteps = unlimitedTime ? 0 : Math.max(100, Math.round((timeoutMs / 60_000) * 20));
      const rawProfile = body.profile === undefined || body.profile === null || body.profile === '' ? null : body.profile;
      const profile = rawProfile === 'auto' ? resolveAutoProfile(goal, mode) : rawProfile;
      const virtualMemories = body.virtualMemories === true;

      if (!goal) return sendJson(res, 400, { error: 'Informe o objetivo da tarefa.' });
      if (profile !== null && !PROFILE_NAMES.includes(profile)) {
        return sendJson(res, 400, { error: `Perfil inválido. Use ${PROFILE_NAMES.join(', ')} ou auto.` });
      }
      if (!requestedHarness) return sendJson(res, 400, { error: 'Motor/harness inválido. Use orchestrator, claude, codex, agy, anthropic, openai ou local.' });
      if (!mode) return sendJson(res, 400, { error: 'Modo inválido. Use desktop ou browser.' });

      const runEnv = effectiveEnv();
      let orchestratorTeam = null;
      let harness = requestedHarness;
      if (requestedHarness === 'orchestrator') {
        const pf = await getPreflightCached({ refresh: false }).catch(() => null);
        orchestratorTeam = buildOrchestratorTeam(pf ?? {}, { mode, env: runEnv });
        if (!orchestratorTeam.ready) {
          return sendJson(res, 400, { error: 'Nenhum motor de IA pronto para o Orquestrador. Configure um assistente ou Ollama.' });
        }
        if (!orchestratorTeam.supportsInProcess || mode !== 'desktop') {
          harness = orchestratorTeam.harnessFallback;
        }
      }
      const isDirectFast = harness === 'local' || harness === 'anthropic' || harness === 'openai';
      if (isDirectFast && mode !== 'desktop') {
        return sendJson(res, 400, { error: 'Motores diretos (Ollama, Anthropic API e OpenAI API) estão disponíveis apenas no modo Desktop real.' });
      }
      const stepsPlan = Array.isArray(body.stepsPlan)
        ? body.stepsPlan.map(s => String(s ?? '').trim()).filter(Boolean).slice(0, 16)
        : [];
      const criterion = rawCriterion || (
        stepsPlan.length > 0
          ? `Concluído após executar todas as etapas confirmadas: ${stepsPlan.map((s, i) => `${i + 1}. ${s}`).join('; ')}.`
          : ''
      );
      if (body.criterionConfirmed !== true || !criterion) {
        return sendJson(res, 400, { error: 'Confirme as etapas antes de iniciar a execução.' });
      }

      const rawContextIds = Array.isArray(body.contextFileIds)
        ? body.contextFileIds.map(x => String(x ?? '').trim()).filter(Boolean)
        : [];
      const referenceDocs = resolveContextFiles(rawContextIds);
      if (rawContextIds.length > 0 && referenceDocs.length === 0) {
        return sendJson(res, 400, {
          error: 'Os arquivos anexados expiraram após reiniciar o EchoFlow. Anexe-os novamente na tela Nova tarefa.',
        });
      }

      const baseAdaptedPrompt = typeof body.adaptedPrompt === 'string' ? body.adaptedPrompt.trim() : '';
      const stepsBlock = stepsPlan.length > 0
        ? `Etapas confirmadas pelo usuário:\n${stepsPlan.map((s, i) => `${i + 1}. ${s}`).join('\n')}`
        : '';
      const adaptedPrompt = [baseAdaptedPrompt, stepsBlock].filter(Boolean).join('\n\n');
      const selectedMemoryIds = Array.isArray(body.selectedMemoryIds)
        ? body.selectedMemoryIds.map(x => String(x).trim()).filter(Boolean).slice(0, 8)
        : [];
      let memoriesContext = '';
      if (selectedMemoryIds.length > 0) {
        const loadedMems = await Promise.all(selectedMemoryIds.map(mid => readMemory(memoriesDir, mid).catch(() => null)));
        memoriesContext = formatMemoriesForPrompt(loadedMems.filter(Boolean));
      }

      const host = harness === 'agy' ? sharedAcpHost() : null;
      const maxContextChars = process.platform === 'win32' && (harness === 'claude' || (harness === 'agy' && !host))
        ? 20_000
        : MAX_TOTAL_CONTEXT_CHARS;
      const referenceContext = referenceDocs.length > 0
        ? formatReferenceDocumentsForPrompt(referenceDocs, { maxChars: maxContextChars })
        : '';
      const referenceFiles = referenceDocs.map(d => ({
        id: d.id,
        filename: d.filename,
        kind: d.kind,
        extractedChars: d.extractedChars,
        pageCount: d.pageCount ?? null,
        truncated: Boolean(d.truncated),
      }));

      try {
        const run = await startFreeformExecution({
          idPrefix: 'run',
          kind: 'freeform',
          goal,
          criterion,
          requestedHarness,
          harness,
          orchestratorTeam,
          mode,
          monitor,
          profile,
          timeoutMs,
          proportionalSteps,
          unlimitedTime,
          virtualMemories,
          allowExecutor: body.allowExecutor !== false && mode === 'desktop',
          fixtureUrl: typeof body.fixtureUrl === 'string' ? body.fixtureUrl.trim() : '',
          adaptedPrompt,
          stepsPlan,
          memoriesContext,
          referenceContext,
          referenceFiles,
          runEnv,
        });
        return sendJson(res, 201, { run: serializeRun(run) });
      } catch (err) {
        if (err?.statusCode === 409) {
          return sendJson(res, 409, {
            error: err.message,
            ...(err.activeRunId ? { activeRunId: err.activeRunId } : {}),
          });
        }
        if (err?.statusCode) {
          return sendJson(res, err.statusCode, { error: err.message });
        }
        throw err;
      }
    }

    // /api/runs/:id/*
    const runMatch = pathname.match(/^\/api\/runs\/([^/]+)(?:\/(.*))?$/);
    if (runMatch) {
      const runId = decodeURIComponent(runMatch[1]);
      const sub = runMatch[2] ?? '';
      const run = runs.get(runId);
      if (!run) return sendJson(res, 404, { error: `Execução não encontrada: ${runId}` });

      if (req.method === 'GET' && sub === '') {
        await syncRunAudit(run);
        return sendJson(res, 200, { run: serializeRun(run), steps: run.steps, logs: run.logs });
      }

      if (req.method === 'GET' && sub === 'events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'Connection': 'keep-alive',
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'DENY',
          'Referrer-Policy': 'no-referrer',
        });
        res.flushHeaders?.();
        run.clients.add(res);
        ensureAuditWatcher(run);

        await syncRunAudit(run).catch(() => {});
        writeSseEvent(res, 'status', serializeRun(run));
        if (run.virtualPlaybook) {
          writeSseEvent(res, 'playbook', run.virtualPlaybook);
        }
        if (run.activeRole) {
          writeSseEvent(res, 'role', run.activeRole);
        }
        for (const step of run.steps) {
          writeSseEvent(res, 'step', step);
        }
        for (const log of run.logs.slice(-40)) {
          writeSseEvent(res, 'output', log);
        }
        if (run.status !== 'running') {
          writeSseEvent(res, 'done', serializeRun(run));
        }

        const keepAlive = setInterval(() => {
          if (!res.writableEnded && !res.destroyed) res.write(': keepalive\n\n');
        }, 15000);
        keepAlive.unref?.();

        req.on('close', () => {
          clearInterval(keepAlive);
          run.clients.delete(res);
          stopAuditWatcherIfIdle(run);
        });
        return;
      }

      if (req.method === 'POST' && sub === 'stop') {
        const result = await stopRun(run);
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && sub === 'learn') {
        await syncRunAudit(run);
        const body = await readJsonBody(req);
        const pf = await getPreflightCached({ refresh: false });
        const engine = run.harness === 'orchestrator'
          ? (run.team?.planner?.engine || pf.recommendedHarness)
          : (['claude', 'codex', 'agy', 'local', 'anthropic', 'openai'].includes(run.harness)
            ? run.harness
            : pf.recommendedHarness);
        if (!engine) {
          return sendJson(res, 400, { error: 'Nenhum motor de IA pronto para extrair memórias desta execução.' });
        }
        const auditRecords = await readAuditRecords(run.auditDir, run.mode);
        const repRaw = await readFile(resolve(run.outDir ?? dirname(run.auditDir), 'report.json'), 'utf8').catch(() => '');
        let rep = null;
        if (repRaw) {
          try { rep = JSON.parse(repRaw); } catch {}
        }
        const result = await extractRunMemories({
          run,
          auditRecords,
          episodes: run.episodes ?? rep?.episodes ?? [],
          agentNotes: run.agentNotes ?? rep?.agentNotes ?? [],
          virtualPlaybook: run.virtualPlaybook ?? null,
          memoriesDir,
          engine,
          env: effectiveEnv(),
          toolsDir,
          acpHost: engine === 'agy' ? sharedAcpHost() : null,
          autoSave: body.autoSave !== false,
          ...(options.runTextTurn ? { runTextTurnFn: options.runTextTurn } : {}),
        });
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && sub === 'playbook/save') {
        if (!run.virtualPlaybook) {
          return sendJson(res, 400, { error: 'Nenhum playbook virtual em memória nesta execução.' });
        }
        const body = await readJsonBody(req);
        const pb = run.virtualPlaybook;
        const bullets = [];
        if (pb.summary) bullets.push(`Resumo: ${String(pb.summary).trim()}`);
        for (const r of Array.isArray(pb.rules) ? pb.rules : []) {
          if (r) bullets.push(`Regra: ${String(r).trim()}`);
        }
        for (const p of Array.isArray(pb.pitfalls) ? pb.pitfalls : []) {
          if (p) bullets.push(`Cuidado: ${String(p).trim()}`);
        }
        for (const s of Array.isArray(pb.steps) ? pb.steps : []) {
          const line = [s.intent, s.ui_hint ? `(UI: ${s.ui_hint})` : '', s.success_signal ? `(Sinal: ${s.success_signal})` : '']
            .filter(Boolean)
            .join(' ')
            .trim();
          if (line) bullets.push(line);
        }
        if (Array.isArray(pb.controls) && pb.controls.length > 0) {
          bullets.push(`Controles: ${pb.controls.join(', ')}`);
        }
        const cleanBullets = bullets.filter(isValidDurableBullet);
        if (cleanBullets.length === 0) {
          return sendJson(res, 400, { error: 'Playbook virtual não possui passos ou fatos úteis para salvar.' });
        }
        const rawId = String(body.id || run.goal || run.id).trim();
        const memId = normalizeEntityMemoryId(rawId) || slugify(rawId) || 'playbook-virtual';
        const title = String(body.title || run.goal || 'Playbook virtual').trim().slice(0, 120);
        const merged = await mergeMemoryBullets(memoriesDir, memId, {
          title,
          tags: ['playbook', 'web'],
          apps: [],
          bullets: cleanBullets.slice(0, 25),
          sourceRunId: run.id,
        });
        return sendJson(res, 201, { ok: true, id: merged.memory.id, memory: merged.memory, addedCount: merged.addedCount });
      }

      if (req.method === 'POST' && sub === 'save') {
        await syncRunAudit(run);
        const body = await readJsonBody(req);
        if (run.steps.length === 0) {
          return sendJson(res, 400, { error: 'Nenhum passo gravado na auditoria desta execução.' });
        }
        const rawName = String(body.name ?? '').trim();
        const taskName = rawName ? slugify(rawName) : slugify(run.goal || run.id);
        const task = await recordTask({
          auditDir: run.auditDir,
          tool: run.mode,
          goal: run.goal || taskName,
          name: taskName,
        });
        if (Array.isArray(task.history) && task.history[0]) {
          task.history[0] = { ...task.history[0], runId: run.id };
        }
        if (run.criterion) {
          task.done = {
            ...task.done,
            criterion: run.criterion,
            confirmed: true,
            confirmedAt: new Date().toISOString(),
          };
        }
        validateTask(task);
        await mkdir(tasksDir, { recursive: true });
        let id = taskName;
        let suffix = 1;
        while (await stat(resolve(tasksDir, `${id}.json`)).then(() => true, () => false)) {
          id = `${taskName}-${++suffix}`;
        }
        const taskPath = resolve(tasksDir, `${id}.json`);
        await writeFile(taskPath, JSON.stringify(task, null, 2) + '\n', 'utf8');

        // Copy fresh recorded PNG/JPEG thumbnails aligned with stepsFromAuditRecords into <id>.assets/.
        const records = await readAuditRecords(run.auditDir, run.mode);
        const assetsDir = resolve(tasksDir, `${id}.assets`);
        let stepIdx = 0;
        for (const rec of records) {
          const isBrowser = rec?.action && typeof rec.action === 'object';
          if (!isBrowser && (rec?.ok !== true || !rec?.params || typeof rec.params !== 'object')) continue;
          const imgFile = isBrowser ? rec.screenshot : (rec.captured !== false ? (rec.after ?? rec.result?.screenshot) : null);
          const contentType = typeof imgFile === 'string' && basename(imgFile) === imgFile ? imageContentType(imgFile) : null;
          if (contentType) {
            const src = resolve(run.auditDir, imgFile);
            const exists = await stat(src).then(() => true, () => false);
            if (exists) {
              const ext = contentType === 'image/png' ? 'png' : 'jpg';
              await mkdir(assetsDir, { recursive: true });
              await copyFile(src, resolve(assetsDir, `step-${String(stepIdx).padStart(3, '0')}.${ext}`)).catch(() => {});
            }
          }
          stepIdx++;
        }

        return sendJson(res, 201, { id, filename: `${id}.json`, task });
      }

      const shotMatch = sub.match(/^screenshots\/([^/]+)$/);
      if (req.method === 'GET' && shotMatch) {
        const file = decodeURIComponent(shotMatch[1]);
        // The eco and balanced profiles save JPEG captures.
        const type = SCREENSHOT_TYPES[extname(file).toLowerCase()];
        if (basename(file) !== file || !type) {
          return sendText(res, 400, 'Invalid screenshot filename');
        }
        const imgPath = resolve(run.auditDir, file);
        const bytes = await readFile(imgPath).catch(err => {
          if (err.code === 'ENOENT') return null;
          throw err;
        });
        if (!bytes) return sendText(res, 404, 'Screenshot not found');
        res.writeHead(200, {
          'Content-Type': type,
          'Content-Length': bytes.length,
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'DENY',
          'Referrer-Policy': 'no-referrer',
          'Cache-Control': 'no-store',
        });
        res.end(bytes);
        return;
      }
    }

    // Saved tasks endpoints
    if (req.method === 'GET' && pathname === '/api/tasks') {
      const tasks = await listSavedTasks();
      return sendJson(res, 200, { tasks });
    }

    const taskMatch = pathname.match(/^\/api\/tasks\/([^/]+)(?:\/(.*))?$/);
    if (taskMatch) {
      const taskId = decodeURIComponent(taskMatch[1]);
      const sub = taskMatch[2] ?? '';

      if (req.method === 'DELETE' && sub === '') {
        const id = sanitizeId(taskId);
        if (!id) return sendJson(res, 400, { error: 'ID de tarefa inválido.' });
        const taskPath = resolve(tasksDir, `${id}.json`);
        const assetsDir = resolve(tasksDir, `${id}.assets`);
        try {
          await rm(taskPath);
        } catch (err) {
          if (err?.code === 'ENOENT') return sendJson(res, 404, { error: 'Tarefa salva não encontrada.' });
          throw err;
        }
        await rm(assetsDir, { recursive: true, force: true }).catch(() => {});
        return sendJson(res, 200, { deleted: true, id });
      }

      if (req.method === 'GET' && sub === 'preview') {
        const preview = await buildTaskPreview(taskId);
        return sendJson(res, 200, preview);
      }

      const thumbMatch = sub.match(/^thumbnails\/([^/]+)$/);
      if (req.method === 'GET' && thumbMatch) {
        const id = sanitizeId(taskId);
        const file = decodeURIComponent(thumbMatch[1]);
        const contentType = imageContentType(file);
        if (!id || basename(file) !== file || !contentType) {
          return sendText(res, 400, 'Invalid thumbnail path');
        }
        const thumbPath = resolve(tasksDir, `${id}.assets`, file);
        const bytes = await readFile(thumbPath).catch(err => {
          if (err.code === 'ENOENT') return null;
          throw err;
        });
        if (!bytes) return sendText(res, 404, 'Thumbnail not found');
        res.writeHead(200, {
          'Content-Type': contentType,
          'Content-Length': bytes.length,
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'DENY',
          'Referrer-Policy': 'no-referrer',
          'Cache-Control': 'no-store',
        });
        res.end(bytes);
        return;
      }

      if ((req.method === 'GET' || req.method === 'HEAD') && sub === 'video') {
        const { id, task } = await loadSavedTask(taskId);
        if (!isAdaptiveVideoTask(task)) {
          return sendText(res, 404, 'Task has no video recording');
        }
        const videoFile = basename(task.video.filename);
        const videoPath = resolve(tasksDir, `${id}.assets`, videoFile);
        const contentType = task.video.mimeType || videoMimeTypeForExt(extname(videoFile));
        return await sendFileWithRange(req, res, videoPath, contentType);
      }

      if (req.method === 'POST' && sub === 'repair') {
        const { id, taskPath, task } = await loadSavedTask(taskId);
        const assetsDir = resolve(tasksDir, `${id}.assets`);
        const repaired = await repairTaskFromAssetsDir(task, assetsDir);
        const afterVerification = inspectTaskVerification(repaired.task);
        if (repaired.repairedSteps === 0 && !repaired.updatedDoneHash) {
          return sendJson(res, 400, {
            error: 'Não há capturas gravadas suficientes em .assets para reconstruir as verificações desta tarefa. Regrave a tarefa.',
            verification: afterVerification,
          });
        }
        const tmpTaskPath = `${taskPath}.tmp-${process.pid}-${Date.now()}`;
        await writeFile(tmpTaskPath, JSON.stringify(repaired.task, null, 2) + '\n', 'utf8');
        await rename(tmpTaskPath, taskPath);
        const preview = await buildTaskPreview(id);
        return sendJson(res, 200, {
          ok: true,
          repairedSteps: repaired.repairedSteps,
          repairedPreconditions: repaired.repairedPreconditions,
          repairedHashes: repaired.repairedHashes,
          updatedDoneHash: repaired.updatedDoneHash,
          verification: afterVerification,
          preview,
        });
      }

      if (req.method === 'POST' && sub === 'replay') {
        const body = await readJsonBody(req);
        if (body.confirmed !== true) {
          return sendJson(res, 400, { error: 'É obrigatório revisar o preview e confirmar antes de reexecutar.' });
        }
        const { id, taskPath, task } = await loadSavedTask(taskId);

        if (isAdaptiveVideoTask(task)) {
          const runEnv = effectiveEnv();
          const requestedHarness = ['claude', 'codex', 'agy', 'local', 'anthropic', 'openai', 'orchestrator'].includes(body.harness)
            ? body.harness
            : (await resolveAnalysisEngine(task.analysis?.engine) || 'codex');
          let orchestratorTeam = null;
          let harness = requestedHarness;
          if (requestedHarness === 'orchestrator') {
            const pf = await getPreflightCached({ refresh: false }).catch(() => null);
            orchestratorTeam = buildOrchestratorTeam(pf ?? {}, { mode: task.tool || 'desktop', env: runEnv });
            if (!orchestratorTeam.ready) {
              return sendJson(res, 400, { error: 'Nenhum motor de IA pronto para o Orquestrador.' });
            }
            if (!orchestratorTeam.supportsInProcess || task.tool !== 'desktop') {
              harness = orchestratorTeam.harnessFallback;
            }
          }
          const rawProfile = body.profile === undefined || body.profile === null || body.profile === '' ? 'balanced' : body.profile;
          const profile = rawProfile === 'auto' ? resolveAutoProfile(task.goal, task.tool) : rawProfile;
          if (profile !== null && !PROFILE_NAMES.includes(profile)) {
            return sendJson(res, 400, { error: `Perfil inválido. Use ${PROFILE_NAMES.join(', ')} ou auto.` });
          }
          const monitor = Number.isInteger(body.monitor) ? body.monitor : (Number.parseInt(String(body.monitor ?? '0'), 10) || 0);
          const rawTimeout = body.timeoutMs;
          const parsedTimeout = rawTimeout === undefined || rawTimeout === null || rawTimeout === '' ? 1_800_000 : Number.parseInt(String(rawTimeout), 10);
          const unlimitedTime = Number.isFinite(parsedTimeout) && parsedTimeout === 0;
          const timeoutMs = unlimitedTime
            ? 0
            : (Number.isFinite(parsedTimeout) ? Math.max(60_000, Math.min(7_200_000, parsedTimeout)) : 1_800_000);
          const proportionalSteps = unlimitedTime ? 0 : Math.max(100, Math.round((timeoutMs / 60_000) * 20));
          const extraInstructions = typeof body.extraInstructions === 'string' ? body.extraInstructions.trim() : '';
          const adaptiveSpec = buildAdaptiveExecutionPrompt(task, { extraInstructions });

          const extraDocs = resolveContextFiles(Array.isArray(body.contextFileIds) ? body.contextFileIds : []);
          const extraContext = extraDocs.length > 0 ? formatReferenceDocumentsForPrompt(extraDocs, { maxChars: 16_000 }) : '';
          const combinedRefContext = [adaptiveSpec.referenceContext, extraContext].filter(Boolean).join('\n\n').slice(0, MAX_TOTAL_CONTEXT_CHARS);

          try {
            const run = await startFreeformExecution({
              idPrefix: 'adaptive',
              kind: 'adaptive-replay',
              taskId: id,
              goal: adaptiveSpec.goal,
              criterion: adaptiveSpec.criterion,
              requestedHarness,
              harness,
              orchestratorTeam,
              mode: task.tool || 'desktop',
              monitor,
              profile,
              timeoutMs,
              proportionalSteps,
              unlimitedTime,
              virtualMemories: body.virtualMemories === true,
              allowExecutor: body.allowExecutor !== false && (task.tool || 'desktop') === 'desktop',
              adaptedPrompt: adaptiveSpec.adaptedPrompt,
              stepsPlan: adaptiveSpec.stepsPlan,
              referenceContext: combinedRefContext,
              referenceFiles: [
                {
                  id: `task-video-${id}`,
                  filename: task.video?.originalFilename || task.video?.filename || 'video',
                  kind: 'video',
                  extractedChars: combinedRefContext.length,
                },
                ...extraDocs.map(d => ({
                  id: d.id,
                  filename: d.filename,
                  kind: d.kind,
                  extractedChars: d.extractedChars,
                  pageCount: d.pageCount ?? null,
                  truncated: Boolean(d.truncated),
                })),
              ],
              runEnv,
            });
            task.history.push({
              timestamp: new Date().toISOString(),
              event: 'adaptive-replay-started',
              harness: requestedHarness,
              ...(extraInstructions ? { note: extraInstructions.slice(0, 200) } : {}),
            });
            const tmpTaskPath = `${taskPath}.tmp-${process.pid}-${Date.now()}`;
            await writeFile(tmpTaskPath, JSON.stringify(task, null, 2) + '\n', 'utf8');
            await rename(tmpTaskPath, taskPath);
            return sendJson(res, 202, { run: serializeRun(run) });
          } catch (err) {
            if (err?.statusCode === 409) {
              return sendJson(res, 409, {
                error: err.message,
                ...(err.activeRunId ? { activeRunId: err.activeRunId } : {}),
              });
            }
            if (err?.statusCode) {
              return sendJson(res, err.statusCode, { error: err.message });
            }
            throw err;
          }
        }

        let fallback;
        if (body.fallback !== undefined && body.fallback !== null && body.fallback !== '') {
          if (!SUPPORTED_FALLBACK_HARNESSES.includes(body.fallback)) {
            return sendJson(res, 400, {
              error: `Fallback inválido. Use ${SUPPORTED_FALLBACK_HARNESSES.join(', ')}.`,
            });
          }
          fallback = body.fallback;
        }
        const verification = inspectTaskVerification(task);
        const allowUnverified = body.allowUnverified === true;
        if (task.tool === 'desktop' && !verification.canReplayStrict && !allowUnverified) {
          return sendJson(res, 400, {
            error: `Esta tarefa possui verificações incompletas (${verification.summary}). Clique em "Reconstruir verificações" ou marque a opção explícita de reexecução sem pré-condição visual.`,
            verification,
          });
        }
        if (fallback && !options.replayTask) {
          const binErr = checkHarnessBinaryError(fallback, effectiveEnv());
          if (binErr) return sendJson(res, 400, { error: binErr });
        }

        if (screenRecorder.getStatus().recording) {
          return sendJson(res, 409, { error: 'Há uma gravação de tela ativa. Pare-a antes de reexecutar uma tarefa.' });
        }
        const existingActive = [...runs.values()].find(r => r.status === 'running');
        if (runStartPending || existingActive) {
          return sendJson(res, 409, {
            error: existingActive
              ? `Já existe uma execução ativa (${existingActive.id}). Pare-a antes de reexecutar.`
              : 'Já existe uma execução sendo iniciada. Aguarde um instante.',
            ...(existingActive ? { activeRunId: existingActive.id } : {}),
          });
        }

        const runId = `replay-${Date.now()}-${++runSeq}`;
        const outDir = resolve(runsDir, runId);
        const auditDir = resolve(outDir, task.tool);
        const abortFile = resolve(outDir, 'user-abort.flag');
        runStartPending = true;
        let run;
        try {
          await mkdir(auditDir, { recursive: true });
          run = createRunRecord({
            id: runId,
            kind: 'replay',
            status: 'running',
            goal: task.goal,
            criterion: task.done.criterion,
            harness: fallback ?? 'replay',
            mode: task.tool,
            monitor: 0,
            taskId: id,
            fallback: fallback ?? null,
            outDir,
            auditDir,
            abortFile,
          });
        } finally {
          runStartPending = false;
        }
        const abortController = new AbortController();
        run.abortController = abortController;
        ensureAuditWatcher(run);

        // Execute replay asynchronously so UI streams live steps via SSE.
        run.replayPromise = (async () => {
          let fixture = null;
          let fixtureUrl = typeof body.fixtureUrl === 'string' && body.fixtureUrl.trim() ? body.fixtureUrl.trim() : undefined;
          try {
            if (task.tool === 'browser' && !fixtureUrl) {
              fixture = createAcceptanceServer();
              fixture.listen(0, '127.0.0.1');
              await once(fixture, 'listening');
              fixtureUrl = `http://127.0.0.1:${fixture.address().port}`;
            }
            const result = await replayTaskFn(task, {
              auditDir,
              artifactDir: auditDir,
              taskPath,
              assetsDir: resolve(tasksDir, `${id}.assets`),
              fallback,
              localRepair: body.localRepair !== false,
              fixtureUrl,
              allowUnverified,
              signal: abortController.signal,
              env: {
                ...effectiveEnv(),
                ECHOFLOW_OWNER_PIDS: buildOwnerPids(),
                ECHOFLOW_ABORT_FILE: abortFile,
              },
              toolsDir,
            });
            run.replayResult = {
              ok: result.ok,
              stepsExecuted: result.stepsExecuted,
              fallbackUsed: Boolean(result.fallbackUsed),
              unverified: Boolean(result.unverified),
              deviation: result.deviation ?? null,
            };
            if (!run.stopRequested && !abortController.signal.aborted) {
              run.status = result.ok ? 'completed' : 'failed';
              if (!result.ok && result.deviation) {
                run.error = `Desvio no passo ${result.deviation.stepIndex + 1}: ${result.deviation.reason}`;
              }
            }
          } catch (error) {
            if (!run.stopRequested && !abortController.signal.aborted) {
              run.status = 'failed';
              run.error = String(error?.message ?? error);
            }
          } finally {
            if (fixture) await new Promise(r => fixture.close(r));
            await syncRunAudit(run).catch(() => {});
            run.finishedAt = run.finishedAt ?? new Date().toISOString();
            broadcast(run, 'status', serializeRun(run));
            broadcast(run, 'done', serializeRun(run));
            stopAuditWatcherIfIdle(run);
          }
        })();

        return sendJson(res, 202, { run: serializeRun(run) });
      }
    }

    // Screen Recorder endpoints (built-in REC -> video + adaptive task)
    if (req.method === 'GET' && pathname === '/api/recorder/status') {
      const capabilities = await screenRecorder.probeCapabilities();
      return sendJson(res, 200, { ...screenRecorder.getStatus(), capabilities });
    }
    if (req.method === 'POST' && pathname === '/api/recorder/start') {
      const existingActive = [...runs.values()].find(r => r.status === 'running');
      if (runStartPending || existingActive) {
        return sendJson(res, 409, {
          error: 'Há uma execução ativa do agente. Pare a execução antes de gravar a tela.',
          ...(existingActive ? { activeRunId: existingActive.id } : {}),
        });
      }
      const body = await readJsonBody(req);
      const recording = await screenRecorder.start({
        monitor: Number.isInteger(body.monitor) ? body.monitor : (Number.parseInt(String(body.monitor ?? '0'), 10) || 0),
        audio: body.audio !== false,
        fps: body.fps,
        taskName: typeof body.taskName === 'string' ? body.taskName : '',
        extraGoal: typeof body.extraGoal === 'string' ? body.extraGoal : '',
        autoSaveTask: body.autoSaveTask !== false,
        harness: typeof body.harness === 'string' ? body.harness : '',
      });
      return sendJson(res, 201, { recording });
    }
    if (req.method === 'POST' && pathname === '/api/recorder/stop') {
      const body = await readJsonBody(req);
      const stopped = await screenRecorder.stop();
      const autoSaveTask = body.autoSaveTask !== undefined ? body.autoSaveTask !== false : stopped.autoSaveTask !== false;
      const taskName = (typeof body.taskName === 'string' && body.taskName.trim()) ? body.taskName.trim() : stopped.taskName;
      const extraGoal = (typeof body.extraGoal === 'string' && body.extraGoal.trim()) ? body.extraGoal.trim() : stopped.extraGoal;
      const harness = (typeof body.harness === 'string' && body.harness.trim()) ? body.harness.trim() : stopped.harness;
      const ext = `.${stopped.format || 'mp4'}`;
      const baseFilename = taskName ? `${slugify(taskName)}${ext}` : `gravacao-${Date.now()}${ext}`;

      try {
        const doc = await ingestVideoIntoContext({
          sourcePath: stopped.outputPath,
          moveSource: true,
          originalFilename: baseFilename,
          sizeBytes: stopped.sizeBytes,
          userGoal: extraGoal,
          recorded: true,
          harness,
          runEnv: effectiveEnv(),
        });
        let savedTask = null;
        let preview = null;
        if (autoSaveTask && doc.adaptiveSteps?.length > 0) {
          savedTask = await saveAdaptiveVideoTask({
            tasksDir,
            taskName,
            sourceVideoPath: doc.videoPath,
            sourceAssetsDir: doc.assetsDir,
            analysisResult: doc,
            goalOverride: extraGoal,
            source: 'recorded',
          });
          preview = await buildTaskPreview(savedTask.id);
        }
        return sendJson(res, 200, {
          recording: stopped,
          file: serializeContextFile(doc, { includeText: false }),
          noTaskSteps: !doc.adaptiveSteps?.length,
          savedTask: savedTask ? { id: savedTask.id, name: savedTask.task.name, goal: savedTask.task.goal } : null,
          preview,
        });
      } finally {
        if (stopped.dir) {
          await rm(stopped.dir, { recursive: true, force: true }).catch(() => {});
        }
      }
    }
    if (req.method === 'POST' && pathname === '/api/recorder/cancel') {
      const resCancel = await screenRecorder.cancel();
      return sendJson(res, 200, resCancel);
    }
    if (req.method === 'POST' && pathname === '/api/recordings/import') {
      const headerName = typeof req.headers['x-echoflow-filename'] === 'string' ? req.headers['x-echoflow-filename'] : '';
      const rawName = headerName || urlObj.searchParams.get('filename') || `gravacao-${Date.now()}.webm`;
      let filename = rawName;
      try { filename = decodeURIComponent(rawName); } catch {}
      const cleanName = sanitizeVideoFilename(filename);
      const ext = extname(cleanName).toLowerCase() || '.webm';
      const taskName = urlObj.searchParams.get('taskName') ?? '';
      const extraGoal = urlObj.searchParams.get('goal') ?? '';
      const harness = urlObj.searchParams.get('harness') ?? '';
      const autoSaveTask = urlObj.searchParams.get('autoSaveTask') !== '0';

      const tempDir = resolve(contextVideosDir, `import-${Date.now()}-${randomBytes(4).toString('hex')}`);
      const tempVideo = resolve(tempDir, `upload${ext}`);
      try {
        const sizeBytes = await streamBodyToFile(req, tempVideo, MAX_VIDEO_UPLOAD_BYTES);
        const doc = await ingestVideoIntoContext({
          sourcePath: tempVideo,
          moveSource: true,
          originalFilename: cleanName,
          sizeBytes,
          userGoal: extraGoal,
          recorded: true,
          harness,
          runEnv: effectiveEnv(),
        });
        let savedTask = null;
        let preview = null;
        if (autoSaveTask && doc.adaptiveSteps?.length > 0) {
          savedTask = await saveAdaptiveVideoTask({
            tasksDir,
            taskName,
            sourceVideoPath: doc.videoPath,
            sourceAssetsDir: doc.assetsDir,
            analysisResult: doc,
            goalOverride: extraGoal,
            source: 'recorded',
          });
          preview = await buildTaskPreview(savedTask.id);
        }
        return sendJson(res, 201, {
          file: serializeContextFile(doc, { includeText: false }),
          noTaskSteps: !doc.adaptiveSteps?.length,
          savedTask: savedTask ? { id: savedTask.id, name: savedTask.task.name, goal: savedTask.task.goal } : null,
          preview,
        });
      } finally {
        await rm(tempDir, { recursive: true, force: true }).catch(() => {});
      }
    }

    // Ephemeral session reference documents (.md, .pdf, .txt) and videos (.mp4, .mkv, .mov, .webm, etc.)
    if (req.method === 'GET' && pathname === '/api/context-files') {
      return sendJson(res, 200, {
        files: [...contextFiles.values()].map(doc => serializeContextFile(doc)),
      });
    }
    if (req.method === 'POST' && pathname === '/api/context-files') {
      const parseOnly = urlObj.searchParams.get('parseOnly') === '1';
      const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
      let filename = '';
      let buffer = null;
      let text = undefined;

      if (!contentType.includes('application/json')) {
        const headerName = typeof req.headers['x-echoflow-filename'] === 'string'
          ? req.headers['x-echoflow-filename']
          : '';
        const queryName = urlObj.searchParams.get('filename') ?? '';
        const rawName = headerName || queryName;
        if (rawName) {
          try {
            filename = decodeURIComponent(rawName);
          } catch {
            filename = rawName;
          }
        }
        if (isSupportedVideoFilename(filename)) {
          if (parseOnly) {
            return sendJson(res, 400, { error: 'Importação direta em Memórias aceita apenas .md, .pdf ou .txt.' });
          }
          const cleanName = sanitizeVideoFilename(filename);
          const ext = extname(cleanName).toLowerCase();
          const docId = `ctx-${Date.now()}-${randomBytes(4).toString('hex')}`;
          const assetsDir = resolve(contextVideosDir, docId);
          const storedVideoPath = resolve(assetsDir, `source${ext}`);
          const userGoal = urlObj.searchParams.get('goal') ?? '';
          const harness = urlObj.searchParams.get('harness') ?? '';
          try {
            const sizeBytes = await streamBodyToFile(req, storedVideoPath, MAX_VIDEO_UPLOAD_BYTES);
            const engine = await resolveAnalysisEngine(harness);
            const analyzed = await analyzeVideoFn({
              videoPath: storedVideoPath,
              originalFilename: cleanName,
              sizeBytes,
              assetsDir,
              userGoal,
              engine,
              env: effectiveEnv(),
              toolsDir,
              acpHost: engine === 'agy' ? sharedAcpHost() : null,
              ...(runVisionTurnFn ? { runVisionTurnFn } : {}),
              ...(options.videoExecFile ? { execFileFn: options.videoExecFile } : {}),
            });
            const doc = {
              id: docId,
              uploadedAt: new Date().toISOString(),
              videoPath: storedVideoPath,
              assetsDir,
              ...analyzed,
            };
            await registerContextDoc(doc);
            return sendJson(res, 201, { file: serializeContextFile(doc) });
          } catch (err) {
            await rm(assetsDir, { recursive: true, force: true }).catch(() => {});
            throw err;
          }
        }
        buffer = await readRawBody(req, MAX_UPLOAD_BYTES);
      } else {
        const body = await readJsonBody(req, Math.ceil(MAX_UPLOAD_BYTES * 1.4) + 65536);
        filename = typeof body.filename === 'string' ? body.filename : '';
        if (typeof body.contentBase64 === 'string') {
          buffer = Buffer.from(body.contentBase64, 'base64');
        } else if (typeof body.text === 'string') {
          text = body.text;
        }
      }

      const parsed = await parseReferenceDocument({
        filename,
        buffer,
        text,
        env: effectiveEnv(),
        ...(options.pdfExecFile ? { execFileFn: options.pdfExecFile } : {}),
      });

      if (parseOnly) {
        const transient = {
          id: null,
          ...parsed,
          uploadedAt: new Date().toISOString(),
        };
        return sendJson(res, 200, { file: serializeContextFile(transient, { includeText: true }) });
      }

      const doc = {
        id: `ctx-${Date.now()}-${randomBytes(4).toString('hex')}`,
        ...parsed,
        uploadedAt: new Date().toISOString(),
      };
      await registerContextDoc(doc);
      return sendJson(res, 201, { file: serializeContextFile(doc) });
    }
    const contextFileSubMatch = pathname.match(/^\/api\/context-files\/([^/]+)\/(.+)$/);
    if (contextFileSubMatch) {
      const fileId = decodeURIComponent(contextFileSubMatch[1]);
      const subPath = contextFileSubMatch[2];
      const doc = contextFiles.get(fileId);
      if (!doc) return sendJson(res, 404, { error: 'Arquivo de referência não encontrado.' });

      if ((req.method === 'GET' || req.method === 'HEAD') && subPath === 'video') {
        if (doc.kind !== 'video' || !doc.videoPath) {
          return sendText(res, 404, 'Not a video document');
        }
        return await sendFileWithRange(req, res, doc.videoPath, doc.video?.mimeType || videoMimeTypeForExt(doc.ext));
      }

      const assetMatch = subPath.match(/^assets\/([^/]+)$/);
      if (req.method === 'GET' && assetMatch) {
        if (doc.kind !== 'video' || !doc.assetsDir) {
          return sendText(res, 404, 'Asset not found');
        }
        const assetFile = decodeURIComponent(assetMatch[1]);
        const ctype = imageContentType(assetFile);
        if (basename(assetFile) !== assetFile || !ctype) {
          return sendText(res, 400, 'Invalid asset path');
        }
        const target = resolve(doc.assetsDir, assetFile);
        const bytes = await readFile(target).catch(err => (err.code === 'ENOENT' ? null : Promise.reject(err)));
        if (!bytes) return sendText(res, 404, 'Asset not found');
        res.writeHead(200, {
          'Content-Type': ctype,
          'Content-Length': bytes.length,
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'DENY',
          'Referrer-Policy': 'no-referrer',
          'Cache-Control': 'no-store',
        });
        res.end(bytes);
        return;
      }

      if (req.method === 'POST' && subPath === 'save-task') {
        if (doc.kind !== 'video' || !doc.videoPath) {
          return sendJson(res, 400, { error: 'Apenas vídeos podem ser salvos diretamente como tarefa adaptativa.' });
        }
        const body = await readJsonBody(req);
        const saved = await saveAdaptiveVideoTask({
          tasksDir,
          taskName: typeof body.name === 'string' ? body.name : '',
          sourceVideoPath: doc.videoPath,
          sourceAssetsDir: doc.assetsDir,
          analysisResult: doc,
          goalOverride: typeof body.goal === 'string' ? body.goal : '',
          criterionOverride: typeof body.criterion === 'string' ? body.criterion : '',
          source: 'upload',
        });
        const preview = await buildTaskPreview(saved.id);
        return sendJson(res, 201, { id: saved.id, task: saved.task, preview });
      }
    }
    const contextFileMatch = pathname.match(/^\/api\/context-files\/([^/]+)$/);
    if (contextFileMatch) {
      const fileId = decodeURIComponent(contextFileMatch[1]);
      if (req.method === 'GET') {
        const doc = contextFiles.get(fileId);
        if (!doc) return sendJson(res, 404, { error: 'Arquivo de referência não encontrado.' });
        return sendJson(res, 200, { file: serializeContextFile(doc, { includeText: true }) });
      }
      if (req.method === 'DELETE') {
        const doc = contextFiles.get(fileId);
        contextFiles.delete(fileId);
        await cleanupContextDoc(doc);
        return sendJson(res, 200, { ok: true, id: fileId });
      }
    }

    // Memories endpoints (memories/*.md)
    if (req.method === 'GET' && pathname === '/api/memories') {
      const memories = await listMemories(memoriesDir);
      return sendJson(res, 200, { memoriesDir, memories });
    }
    if (req.method === 'POST' && pathname === '/api/memories') {
      const body = await readJsonBody(req);
      const saved = body.merge
        ? (await mergeMemoryBullets(memoriesDir, body.id || body.title, body)).memory
        : await saveMemory(memoriesDir, body.id || body.title, body);
      return sendJson(res, 201, { memory: saved });
    }
    const memMatch = pathname.match(/^\/api\/memories\/([^/]+)$/);
    if (memMatch) {
      const memId = decodeURIComponent(memMatch[1]);
      if (req.method === 'GET') {
        const memory = await readMemory(memoriesDir, memId);
        return sendJson(res, 200, { memory });
      }
      if (req.method === 'PUT') {
        const body = await readJsonBody(req);
        const memory = await saveMemory(memoriesDir, memId, body);
        return sendJson(res, 200, { memory });
      }
      if (req.method === 'DELETE') {
        const resDel = await deleteMemory(memoriesDir, memId);
        return sendJson(res, 200, resDel);
      }
    }

    return sendJson(res, 404, { error: 'Rota não encontrada.' });
  }

  const server = createServer((req, res) => {
    handleRequest(req, res).catch(error => {
      const status = error?.statusCode ?? 500;
      if (!res.headersSent) {
        sendJson(res, status, { error: String(error?.message ?? error) });
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });

  const api = {
    server,
    token,
    host,
    runsDir,
    tasksDir,
    get port() {
      const addr = server.address();
      return typeof addr === 'object' && addr ? addr.port : requestedPort;
    },
    get url() {
      return `http://${host}:${api.port}/?token=${token}`;
    },
    setWindowPid(pid) {
      windowPid = Number.isInteger(pid) && pid > 1 && pid !== process.pid ? pid : null;
    },
    attachRun(meta) {
      const run = createRunRecord(meta);
      ensureAuditWatcher(run);
      return serializeRun(run);
    },
    getRun(id) {
      const run = runs.get(id);
      return run ? serializeRun(run) : null;
    },
    async start() {
      await mkdir(runsDir, { recursive: true });
      await mkdir(tasksDir, { recursive: true });
      server.listen(requestedPort, host);
      await once(server, 'listening');
      return api;
    },
    async close() {
      const cleanupWaits = [];
      for (const run of runs.values()) {
        run.stopRequested = true;
        if (run.child?.pid) killProcessTree(run.child.pid);
        if (run.abortController) run.abortController.abort();
        if (run.replayPromise) cleanupWaits.push(run.replayPromise.catch(() => {}));
        if (run.localPromise) cleanupWaits.push(run.localPromise.catch(() => {}));
        if (run.pollTimer) clearInterval(run.pollTimer);
        if (run.fsWatcher) run.fsWatcher.close();
        for (const clientRes of run.clients) {
          try { clientRes.end(); } catch {}
        }
        run.clients.clear();
      }
      const docsToClean = [...contextFiles.values()];
      contextFiles.clear();
      cleanupWaits.push(screenRecorder.close().catch(() => {}));
      for (const doc of docsToClean) {
        if (doc?.assetsDir) cleanupWaits.push(cleanupContextDoc(doc));
      }
      if (acpHost) {
        acpHost.cancelAll();
        const host = acpHost;
        acpHost = null;
        cleanupWaits.push(host.close().catch(() => {}));
      }
      if (cleanupWaits.length > 0) {
        await Promise.race([Promise.allSettled(cleanupWaits), new Promise(r => setTimeout(r, 1200))]);
      }
      server.closeIdleConnections?.();
      await new Promise(resolveClose => server.close(resolveClose));
    },
  };

  return api;
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  const args = process.argv.slice(2);
  const portIdx = args.indexOf('--port');
  const port = portIdx >= 0 ? Number.parseInt(args[portIdx + 1], 10) : undefined;
  const app = createAppServer({ ...(Number.isInteger(port) ? { port } : {}) });
  app.start()
    .then(() => {
      console.log(`EchoFlow App pronto em:\n  ${app.url}\n`);
      console.log('Ligado exclusivamente em 127.0.0.1 com token aleatório por sessão. Pressione Ctrl+C para encerrar.');
    })
    .catch(err => {
      console.error(`Falha ao iniciar EchoFlow App: ${err?.message ?? err}`);
      process.exit(1);
    });

  const shutdown = () => {
    app.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
