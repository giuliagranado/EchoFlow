import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createProvider } from '../grounding/providers.mjs';
import { chooseMethod } from './route.mjs';

export const DEFAULT_MAX_DOWNLOAD_BYTES = 10 * 1024 * 1024;
export const DEFAULT_DOWNLOAD_TIMEOUT_MS = 30_000;

function isWithinBase(basePath, candidatePath) {
  const rel = relative(basePath, candidatePath);
  if (!rel || rel === '.' || rel === '..') return false;
  if (isAbsolute(rel)) return false;
  if (rel.startsWith(`..${sep}`) || rel.startsWith('../') || rel.startsWith('..\\')) return false;
  return true;
}

async function nearestExistingAncestor(targetPath) {
  let current = targetPath;
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return current;
}

export async function resolveWorkspacePath(workspaceDir, userPath) {
  if (typeof userPath !== 'string' || !userPath.trim() || userPath.includes('\0')) {
    throw new Error(`Caminho inválido: ${JSON.stringify(userPath)}`);
  }
  const baseDir = resolve(workspaceDir ?? process.cwd());
  const candidate = resolve(baseDir, userPath.trim());

  if (!isWithinBase(baseDir, candidate)) {
    throw new Error(`Caminho fora do workspace permitido: ${userPath}`);
  }

  const baseReal = await realpath(baseDir).catch(() => baseDir);
  if (existsSync(candidate)) {
    const candidateReal = await realpath(candidate);
    if (!isWithinBase(baseReal, candidateReal)) {
      throw new Error(`Symlink escapa do workspace permitido: ${userPath}`);
    }
  } else {
    const ancestor = await nearestExistingAncestor(dirname(candidate));
    const ancestorReal = await realpath(ancestor).catch(() => ancestor);
    const relAncestor = relative(baseReal, ancestorReal);
    if (
      relAncestor === '..' ||
      isAbsolute(relAncestor) ||
      relAncestor.startsWith(`..${sep}`) ||
      relAncestor.startsWith('../') ||
      relAncestor.startsWith('..\\')
    ) {
      throw new Error(`Diretório pai escapa do workspace permitido: ${userPath}`);
    }
  }

  return {
    baseDir,
    fullPath: candidate,
    relativePath: relative(baseDir, candidate),
  };
}

function validateHttpUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`URL inválida: ${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Protocolo não permitido (${parsed.protocol}); apenas http: e https: são aceitos.`);
  }
  return parsed;
}

async function readResponseWithLimit(response, maxBytes, abortController) {
  const headerLen = response.headers?.get?.('content-length');
  if (headerLen !== null && headerLen !== undefined && headerLen !== '') {
    const expected = Number(headerLen);
    if (Number.isFinite(expected) && expected > maxBytes) {
      abortController?.abort();
      await response.body?.cancel?.().catch(() => {});
      throw new Error(`Download excede o limite de ${maxBytes} bytes (Content-Length: ${expected}).`);
    }
  }

  if (!response.body) {
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.length > maxBytes) {
      throw new Error(`Download excede o limite de ${maxBytes} bytes (${buf.length} bytes).`);
    }
    return buf;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        abortController?.abort();
        await reader.cancel('size limit exceeded').catch(() => {});
        throw new Error(`Download excede o limite de ${maxBytes} bytes (recebidos > ${maxBytes} bytes).`);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

export async function executeCodeOp(
  opSpec,
  {
    workspaceDir = process.cwd(),
    maxDownloadBytes = DEFAULT_MAX_DOWNLOAD_BYTES,
    maxReadBytes = DEFAULT_MAX_DOWNLOAD_BYTES,
    timeoutMs = DEFAULT_DOWNLOAD_TIMEOUT_MS,
    fetchImpl = globalThis.fetch,
  } = {}
) {
  if (!opSpec || typeof opSpec !== 'object') {
    throw new Error('Operação de código ausente ou inválida.');
  }

  if (opSpec.op === 'download') {
    const parsedUrl = validateHttpUrl(opSpec.url);
    let resolved = await resolveWorkspacePath(workspaceDir, opSpec.path);

    if (existsSync(resolved.fullPath)) {
      const st = await stat(resolved.fullPath);
      if (st.isDirectory()) {
        const name = basename(parsedUrl.pathname) || 'download';
        resolved = await resolveWorkspacePath(resolved.baseDir, join(resolved.relativePath, name));
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error(`Download excedeu timeout de ${timeoutMs}ms`)), timeoutMs);
    let response;
    let buf;
    try {
      response = await fetchImpl(parsedUrl.href, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
      });
      if (response.url) {
        validateHttpUrl(response.url);
      }
      if (!response.ok) {
        await response.body?.cancel?.().catch(() => {});
        throw new Error(`Falha HTTP ${response.status} ao baixar ${parsedUrl.href}`);
      }
      buf = await readResponseWithLimit(response, maxDownloadBytes, controller);
    } finally {
      clearTimeout(timer);
    }

    await mkdir(dirname(resolved.fullPath), { recursive: true });
    await writeFile(resolved.fullPath, buf);

    return {
      op: 'download',
      url: parsedUrl.href,
      path: resolved.fullPath,
      relativePath: resolved.relativePath,
      bytes: buf.length,
      status: response.status,
      contentType: response.headers?.get?.('content-type') ?? null,
    };
  }

  if (opSpec.op === 'readFile') {
    const resolved = await resolveWorkspacePath(workspaceDir, opSpec.path);
    const st = await stat(resolved.fullPath);
    if (!st.isFile()) {
      throw new Error(`Caminho não é um arquivo regular: ${resolved.relativePath}`);
    }
    if (st.size > maxReadBytes) {
      throw new Error(`Arquivo excede o limite de ${maxReadBytes} bytes (${st.size} bytes).`);
    }
    const content = await readFile(resolved.fullPath, 'utf8');
    return {
      op: 'readFile',
      path: resolved.fullPath,
      relativePath: resolved.relativePath,
      bytes: Buffer.byteLength(content, 'utf8'),
      content,
    };
  }

  throw new Error(`Operação de código não suportada: ${String(opSpec.op)}`);
}

function parseDesktopReply(reply) {
  const blocks = Array.isArray(reply?.content) ? reply.content : [];
  const textBlocks = blocks.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text);
  const rawText = textBlocks.join('\n').trim();
  const imageBlock = blocks.find(b => b?.type === 'image' && typeof b.data === 'string') ?? null;

  if (reply?.isError) {
    throw new Error(rawText || 'Desktop tool returned an error');
  }

  let report = {};
  if (rawText) {
    try {
      report = JSON.parse(rawText);
    } catch {
      report = { rawText };
    }
  }
  return { report, imageBase64: imageBlock?.data ?? null };
}

function readPngDimensions(buffer, report = {}) {
  if (Number.isInteger(report.width) && report.width > 0 && Number.isInteger(report.height) && report.height > 0) {
    return { width: report.width, height: report.height };
  }
  if (buffer.length >= 24 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    const width = buffer.readUInt32BE(16);
    const height = buffer.readUInt32BE(20);
    if (width > 0 && height > 0) return { width, height };
  }
  throw new Error('Não foi possível determinar as dimensões (width, height) do screenshot PNG.');
}

function resolveGroundingProvider(provider, providerOptions) {
  if (provider && typeof provider === 'object' && typeof provider.locate === 'function') {
    return provider;
  }
  const name = typeof provider === 'string' && provider.trim()
    ? provider.trim()
    : (process.env.ECHOFLOW_GROUNDING_PROVIDER ?? 'claude');
  return createProvider(name, providerOptions);
}

export async function act({
  client,
  instruction,
  provider,
  workspaceDir = process.cwd(),
  platform = process.platform,
  window,
  monitor,
  maxDownloadBytes = DEFAULT_MAX_DOWNLOAD_BYTES,
  providerOptions,
  capabilities = {},
} = {}) {
  const t0 = performance.now();

  // 1. Check pure code op first (avoids unnecessary UI/desktop calls)
  if (capabilities.code !== false) {
    const preDecision = chooseMethod({
      instruction,
      elements: [],
      capabilities: { code: true, uia: false, vision: true },
    });
    if (preDecision.method === 'code') {
      const result = await executeCodeOp(preDecision.target, {
        workspaceDir,
        maxDownloadBytes,
      });
      return {
        method: 'code',
        reason: preDecision.reason,
        result,
        latencyMs: Math.round(performance.now() - t0),
      };
    }
  }

  if (!client || typeof client.callTool !== 'function') {
    throw new Error('Cliente MCP inválido ou ausente para ação de desktop.');
  }

  // 2. Try UI Automation elements on Windows unless disabled
  let elements = [];
  let uiaAvailable = false;
  let latestReport = null;
  let latestImageBase64 = null;

  if (platform === 'win32' && capabilities.uia !== false) {
    try {
      const elementsArgs = {
        action: 'elements',
        ...(window ? { window } : {}),
        ...(monitor !== undefined ? { monitor } : {}),
      };
      const reply = await client.callTool({ name: 'desktop', arguments: elementsArgs });
      const parsed = parseDesktopReply(reply);
      if (Array.isArray(parsed.report?.elements)) {
        elements = parsed.report.elements;
        uiaAvailable = elements.length > 0;
      }
      latestReport = parsed.report;
      latestImageBase64 = parsed.imageBase64;
    } catch {
      // Skip UIA on error and fall back to vision
      elements = [];
      uiaAvailable = false;
    }
  }

  // 3. Route between UIA and Vision
  const decision = chooseMethod({
    instruction,
    elements,
    capabilities: { code: false, uia: uiaAvailable, vision: capabilities.vision !== false },
  });

  if (decision.method === 'uia') {
    const clickMarkArgs = {
      action: 'click_mark',
      mark: decision.target,
      ...(monitor !== undefined ? { monitor } : {}),
    };
    const reply = await client.callTool({ name: 'desktop', arguments: clickMarkArgs });
    const parsed = parseDesktopReply(reply);
    return {
      method: 'uia',
      reason: decision.reason,
      result: {
        mark: decision.target,
        report: parsed.report,
      },
      latencyMs: Math.round(performance.now() - t0),
    };
  }

  // 4. Vision path: ensure we have the latest screenshot, save to temp PNG, ground, and click
  if (!latestImageBase64) {
    const screenshotArgs = {
      action: 'screenshot',
      ...(monitor !== undefined ? { monitor } : {}),
    };
    const shotReply = await client.callTool({ name: 'desktop', arguments: screenshotArgs });
    const parsedShot = parseDesktopReply(shotReply);
    latestReport = parsedShot.report;
    latestImageBase64 = parsedShot.imageBase64;
  }

  if (!latestImageBase64) {
    throw new Error('Desktop não retornou imagem PNG de screenshot para grounding visual.');
  }

  const pngBuffer = Buffer.from(latestImageBase64, 'base64');
  const { width, height } = readPngDimensions(pngBuffer, latestReport ?? {});
  const groundingProvider = resolveGroundingProvider(provider, providerOptions);

  const tempDir = await mkdtemp(join(tmpdir(), 'echoflow-executor-'));
  const tempImagePath = join(tempDir, 'screenshot.png');
  let located;
  try {
    await writeFile(tempImagePath, pngBuffer);
    located = await groundingProvider.locate({
      imagePath: tempImagePath,
      width,
      height,
      instruction,
    });
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }

  if (!Number.isInteger(located?.x) || !Number.isInteger(located?.y) || located.x < 0 || located.y < 0 || located.x >= width || located.y >= height) {
    throw new Error(`Coordenadas inválidas do provedor de grounding: ${JSON.stringify(located)}`);
  }

  if (monitor !== undefined) {
    if (latestReport?.monitor !== monitor) throw new Error('Captura pertence a outro monitor');
    const confirmation = parseDesktopReply(await client.callTool({
      name: 'desktop', arguments: { action: 'screenshot', monitor },
    }));
    if (confirmation.report.monitor !== monitor || confirmation.imageBase64 !== latestImageBase64) {
      throw new Error('A tela mudou durante a localização; observe novamente antes de clicar');
    }
  }
  const clickArgs = {
    action: 'click',
    x: located.x,
    y: located.y,
    ...(monitor !== undefined ? { monitor } : {}),
  };
  const clickReply = await client.callTool({ name: 'desktop', arguments: clickArgs });
  const parsedClick = parseDesktopReply(clickReply);

  return {
    method: 'vision',
    reason: decision.reason,
    result: {
      x: located.x,
      y: located.y,
      grounding: located,
      report: parsedClick.report,
    },
    latencyMs: Math.round(performance.now() - t0),
  };
}
