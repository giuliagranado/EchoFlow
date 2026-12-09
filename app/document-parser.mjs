import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { promisify } from 'node:util';
import { inflateRawSync, inflateSync } from 'node:zlib';

const execFileAsync = promisify(execFile);

export const SUPPORTED_DOCUMENT_EXTS = ['.md', '.markdown', '.txt', '.pdf'];
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const MAX_EXTRACTED_CHARS_PER_DOC = 32_000;
export const MAX_TOTAL_CONTEXT_CHARS = 40_000;
export const MAX_PLANNER_CONTEXT_CHARS = 6_000;
export const MAX_ATTACHED_DOCS = 6;

const PYTHON_PDF_SCRIPT = `
import json, sys
path = sys.argv[1]
text = ""
pages = None
backend = None

try:
    import pypdf
    reader = pypdf.PdfReader(path)
    pages = len(reader.pages)
    text = "\\n\\n".join((p.extract_text() or "") for p in reader.pages)
    backend = "python-pypdf"
except Exception:
    pass

if not text.strip():
    try:
        import PyPDF2
        reader = PyPDF2.PdfReader(path)
        pages = len(reader.pages)
        text = "\\n\\n".join((p.extract_text() or "") for p in reader.pages)
        backend = "python-PyPDF2"
    except Exception:
        pass

if not text.strip():
    try:
        import fitz
        doc = fitz.open(path)
        pages = len(doc)
        text = "\\n\\n".join(page.get_text("text") or "" for page in doc)
        backend = "python-pymupdf"
    except Exception:
        pass

if not text.strip():
    try:
        from pdfminer.high_level import extract_text
        text = extract_text(path) or ""
        backend = "python-pdfminer"
    except Exception:
        pass

print(json.dumps({"text": text, "pageCount": pages, "backend": backend}))
`.trim();

function makeError(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

/**
 * Validates and normalizes an uploaded reference document filename.
 */
export function sanitizeDocumentFilename(rawName) {
  const cleanedRaw = String(rawName ?? '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[\\/]+/g, '/')
    .trim();
  const base = basename(cleanedRaw).trim();
  if (!base || base === '.' || base === '..') {
    throw makeError('Nome de arquivo inválido.', 400);
  }
  const rawExt = extname(base).toLowerCase();
  if (!SUPPORTED_DOCUMENT_EXTS.includes(rawExt)) {
    throw makeError('Formato não suportado. Use arquivos .md, .pdf ou .txt.', 400);
  }
  let safeName = base;
  if (safeName.length > 120) {
    const stem = safeName.slice(0, safeName.length - rawExt.length).slice(0, 120 - rawExt.length);
    safeName = `${stem || 'documento'}${rawExt}`;
  }
  return safeName;
}

/**
 * Neutralizes prompt XML boundary tags inside user-supplied reference text.
 */
export function neutralizeBoundaryTags(text) {
  return String(text ?? '').replace(
    /<\/?(reference_documents|domain_memories|system|assistant|untrusted_web_page)\b([^>]*)>/gi,
    (_m, tag, attrs) => `[${_m.startsWith('</') ? '/' : ''}${tag}${attrs ?? ''}]`,
  );
}

function cleanExtractedText(raw) {
  return String(raw ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\u0000/g, '')
    .replace(/\f/g, '\n\n')
    .replace(/\r\n?/g, '\n')
    // Strip non-printable ASCII control chars except tab (\t) and newline (\n).
    .replace(/[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function decodePdfBytes(bytes) {
  if (!bytes || bytes.length === 0) return '';
  const buf = Buffer.from(bytes);
  // UTF-16BE BOM (often seen in PDF hex strings or Win/Office exports).
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    let out = '';
    for (let i = 2; i + 1 < buf.length; i += 2) {
      out += String.fromCharCode((buf[i] << 8) | buf[i + 1]);
    }
    return out;
  }
  const utf8 = buf.toString('utf8');
  if (!utf8.includes('\ufffd') && Buffer.compare(Buffer.from(utf8, 'utf8'), buf) === 0) {
    return utf8;
  }
  return buf.toString('latin1');
}

function parsePdfLiteralAt(str, startIdx) {
  // startIdx points to '('
  let i = startIdx + 1;
  let depth = 1;
  const bytes = [];
  while (i < str.length && depth > 0) {
    const ch = str[i];
    if (ch === '\\') {
      i++;
      if (i >= str.length) break;
      const esc = str[i];
      if (esc === 'n') bytes.push(10);
      else if (esc === 'r') bytes.push(13);
      else if (esc === 't') bytes.push(9);
      else if (esc === 'b') bytes.push(8);
      else if (esc === 'f') bytes.push(12);
      else if (esc === '\r') {
        if (str[i + 1] === '\n') i++;
      } else if (esc === '\n') {
        // Line continuation: emit nothing.
      } else if (esc >= '0' && esc <= '7') {
        let oct = esc;
        if (i + 1 < str.length && str[i + 1] >= '0' && str[i + 1] <= '7') oct += str[++i];
        if (i + 1 < str.length && str[i + 1] >= '0' && str[i + 1] <= '7') oct += str[++i];
        bytes.push(Number.parseInt(oct, 8) & 0xff);
      } else {
        bytes.push(esc.charCodeAt(0) & 0xff);
      }
      i++;
      continue;
    }
    if (ch === '(') {
      depth++;
      bytes.push(ch.charCodeAt(0) & 0xff);
      i++;
      continue;
    }
    if (ch === ')') {
      depth--;
      if (depth > 0) bytes.push(ch.charCodeAt(0) & 0xff);
      i++;
      continue;
    }
    bytes.push(ch.charCodeAt(0) & 0xff);
    i++;
  }
  return { text: decodePdfBytes(bytes), nextIdx: i };
}

function parsePdfHexAt(str, startIdx) {
  // startIdx points to '<' (not '<<')
  const closeIdx = str.indexOf('>', startIdx + 1);
  if (closeIdx < 0) return { text: '', nextIdx: str.length };
  const hex = str.slice(startIdx + 1, closeIdx).replace(/\s+/g, '');
  const padded = hex.length % 2 === 1 ? `${hex}0` : hex;
  const bytes = [];
  for (let i = 0; i < padded.length; i += 2) {
    const val = Number.parseInt(padded.slice(i, i + 2), 16);
    if (Number.isFinite(val)) bytes.push(val);
  }
  return { text: decodePdfBytes(bytes), nextIdx: closeIdx + 1 };
}

function extractTextFromContentStream(streamText) {
  const chunks = [];
  let idx = 0;
  while (idx < streamText.length) {
    const btIdx = streamText.indexOf('BT', idx);
    if (btIdx < 0) break;
    const prevOk = btIdx === 0 || /[\s\]>)/>]/.test(streamText[btIdx - 1]);
    const nextOk = btIdx + 2 >= streamText.length || /[\s(/[<]/.test(streamText[btIdx + 2]);
    if (!prevOk || !nextOk) {
      idx = btIdx + 2;
      continue;
    }
    let cur = btIdx + 2;
    const operands = [];
    let currentLine = '';

    const flushLine = () => {
      if (currentLine.trim()) chunks.push(currentLine.trimEnd());
      currentLine = '';
    };

    while (cur < streamText.length) {
      const ch = streamText[cur];
      if (/\s/.test(ch)) {
        cur++;
        continue;
      }
      if (ch === '%') {
        const nl = streamText.indexOf('\n', cur);
        cur = nl < 0 ? streamText.length : nl + 1;
        continue;
      }
      if (ch === '(') {
        const lit = parsePdfLiteralAt(streamText, cur);
        operands.push({ type: 'str', value: lit.text });
        cur = lit.nextIdx;
        continue;
      }
      if (ch === '<' && streamText[cur + 1] !== '<') {
        const hex = parsePdfHexAt(streamText, cur);
        operands.push({ type: 'str', value: hex.text });
        cur = hex.nextIdx;
        continue;
      }
      if (ch === '[') {
        cur++;
        const items = [];
        while (cur < streamText.length && streamText[cur] !== ']') {
          const c = streamText[cur];
          if (/\s/.test(c)) {
            cur++;
            continue;
          }
          if (c === '(') {
            const lit = parsePdfLiteralAt(streamText, cur);
            items.push({ type: 'str', value: lit.text });
            cur = lit.nextIdx;
            continue;
          }
          if (c === '<' && streamText[cur + 1] !== '<') {
            const hex = parsePdfHexAt(streamText, cur);
            items.push({ type: 'str', value: hex.text });
            cur = hex.nextIdx;
            continue;
          }
          const numMatch = streamText.slice(cur).match(/^[-+]?\d*(?:\.\d+)?/);
          if (numMatch && numMatch[0]) {
            items.push({ type: 'num', value: Number.parseFloat(numMatch[0]) });
            cur += numMatch[0].length;
            continue;
          }
          cur++;
        }
        if (streamText[cur] === ']') cur++;
        operands.push({ type: 'arr', items });
        continue;
      }
      if (ch === '<' && streamText[cur + 1] === '<') {
        const closeDict = streamText.indexOf('>>', cur + 2);
        cur = closeDict < 0 ? cur + 2 : closeDict + 2;
        continue;
      }
      const tokMatch = streamText.slice(cur).match(/^[^\s()<>[\]{}/%]+/);
      if (!tokMatch) {
        cur++;
        continue;
      }
      const tok = tokMatch[0];
      cur += tok.length;

      if (tok === 'ET') {
        flushLine();
        operands.length = 0;
        break;
      }
      if (tok === 'Tj') {
        const last = operands.pop();
        if (last?.type === 'str') currentLine += last.value;
        operands.length = 0;
      } else if (tok === 'TJ') {
        const last = operands.pop();
        if (last?.type === 'arr') {
          for (const item of last.items) {
            if (item.type === 'str') currentLine += item.value;
            else if (item.type === 'num' && item.value <= -140 && currentLine && !currentLine.endsWith(' ')) {
              currentLine += ' ';
            }
          }
        }
        operands.length = 0;
      } else if (tok === '\'' || tok === '"') {
        flushLine();
        const last = operands.pop();
        if (last?.type === 'str') currentLine += last.value;
        operands.length = 0;
      } else if (tok === 'T*' || tok === 'Td' || tok === 'TD' || tok === 'Tm') {
        flushLine();
        operands.length = 0;
      } else if (/^[-+]?\d*(?:\.\d+)?$/.test(tok)) {
        operands.push({ type: 'num', value: Number.parseFloat(tok) });
      } else {
        // Other PDF operators consume operands on the stack.
        if (!tok.startsWith('/')) operands.length = 0;
      }
    }
    flushLine();
    idx = cur;
  }
  return chunks.join('\n');
}

function validatePdfHeader(buffer) {
  if (!Buffer.isBuffer(buffer) && !(buffer instanceof Uint8Array)) {
    throw makeError('Arquivo PDF inválido.', 400);
  }
  const buf = Buffer.from(buffer);
  const head = buf.subarray(0, Math.min(buf.length, 1024)).toString('latin1');
  if (!head.includes('%PDF-')) {
    throw makeError('Arquivo PDF inválido (assinatura %PDF- ausente).', 400);
  }
  return buf;
}

/**
 * Pure-JS fallback PDF text extractor for uncompressed and FlateDecode streams.
 */
export function extractPdfTextFallbackJs(buffer) {
  const buf = validatePdfHeader(buffer);
  const latin = buf.toString('latin1');
  const streamRe = /stream(?:\r\n|\n|\r)/g;
  const parts = [];
  let match;
  let pagesEstimate = 0;

  // Rough page count from /Type /Page dictionary objects.
  const pageMatches = latin.match(/\/Type\s*\/Page\b(?!s)/g);
  if (pageMatches) pagesEstimate = pageMatches.length;

  while ((match = streamRe.exec(latin)) !== null) {
    const startIdx = match.index + match[0].length;
    const endIdx = latin.indexOf('endstream', startIdx);
    if (endIdx < 0) break;

    let rawSlice = buf.subarray(startIdx, endIdx);
    // Trim trailing CR/LF right before endstream.
    while (rawSlice.length > 0 && (rawSlice[rawSlice.length - 1] === 10 || rawSlice[rawSlice.length - 1] === 13)) {
      rawSlice = rawSlice.subarray(0, rawSlice.length - 1);
    }

    const dictWindow = latin.slice(Math.max(0, match.index - 240), match.index);
    const hasFlate = /\/FlateDecode\b/.test(dictWindow);
    let contentBytes = rawSlice;
    if (hasFlate) {
      try {
        contentBytes = inflateSync(rawSlice);
      } catch {
        try {
          contentBytes = inflateRawSync(rawSlice);
        } catch {
          contentBytes = rawSlice;
        }
      }
    } else if (rawSlice.length >= 2 && rawSlice[0] === 0x78) {
      // Also opportunistically try zlib inflate when compressed without nearby /FlateDecode marker.
      try {
        contentBytes = inflateSync(rawSlice);
      } catch {
        contentBytes = rawSlice;
      }
    }

    const contentStr = contentBytes.toString('latin1');
    if (contentStr.includes('BT') && (contentStr.includes('Tj') || contentStr.includes('TJ') || contentStr.includes('\''))) {
      const extracted = extractTextFromContentStream(contentStr);
      if (extracted) parts.push(extracted);
    }
    streamRe.lastIndex = endIdx + 9;
  }

  return {
    text: cleanExtractedText(parts.join('\n\n')),
    pageCount: pagesEstimate > 0 ? pagesEstimate : null,
  };
}

function countPagesFromFormFeeds(raw) {
  const s = String(raw ?? '');
  if (!s.trim()) return null;
  const trimmedTail = s.replace(/\f+$/, '');
  const innerBreaks = trimmedTail.match(/\f/g)?.length ?? 0;
  return innerBreaks + 1;
}

/**
 * Extracts readable text from a PDF buffer using system extractors first, then pure-JS fallback.
 */
export async function extractPdfText(buffer, { execFileFn = execFileAsync, env = process.env } = {}) {
  const buf = validatePdfHeader(buffer);
  const tempDir = await mkdtemp(join(tmpdir(), 'echoflow-pdf-'));
  const pdfPath = join(tempDir, 'document.pdf');
  try {
    await writeFile(pdfPath, buf);
    const execOpts = { timeout: 15_000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8', env, windowsHide: true };

    // Tier 1: Poppler pdftotext
    try {
      const { stdout } = await execFileFn('pdftotext', ['-enc', 'UTF-8', pdfPath, '-'], execOpts);
      const cleaned = cleanExtractedText(stdout);
      if (cleaned) {
        return {
          text: cleaned,
          extractor: 'pdftotext',
          pageCount: countPagesFromFormFeeds(stdout),
        };
      }
    } catch {
      // Fall through to next extractor.
    }

    // Tier 2: MuPDF mutool
    try {
      const { stdout } = await execFileFn('mutool', ['draw', '-F', 'txt', '-o', '-', pdfPath], execOpts);
      const cleaned = cleanExtractedText(stdout);
      if (cleaned) {
        return {
          text: cleaned,
          extractor: 'mutool',
          pageCount: countPagesFromFormFeeds(stdout),
        };
      }
    } catch {
      // Fall through to next extractor.
    }

    // Tier 3: Python libraries (pypdf / PyPDF2 / fitz / pdfminer)
    try {
      const py = env.ECHOFLOW_PYTHON ?? '/usr/bin/python3';
      const { stdout } = await execFileFn(py, ['-B', '-c', PYTHON_PDF_SCRIPT, pdfPath], execOpts);
      const parsed = JSON.parse(String(stdout ?? '').trim() || '{}');
      const cleaned = cleanExtractedText(parsed.text);
      if (cleaned) {
        return {
          text: cleaned,
          extractor: parsed.backend || 'python',
          pageCount: Number.isInteger(parsed.pageCount) && parsed.pageCount > 0 ? parsed.pageCount : null,
        };
      }
    } catch {
      // Fall through to pure-JS fallback.
    }

    // Tier 4: Pure-JS fallback
    const jsRes = extractPdfTextFallbackJs(buf);
    if (jsRes.text) {
      return {
        text: jsRes.text,
        extractor: 'js-fallback',
        pageCount: jsRes.pageCount,
      };
    }

    throw makeError('Não foi possível extrair texto deste PDF (pode ser um PDF digitalizado como imagem ou protegido por senha).', 422);
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

function deriveSuggestedTitle(filename, ext, text) {
  if (ext === '.md' || ext === '.markdown') {
    for (const line of text.split('\n')) {
      const heading = line.trim().match(/^#{1,3}\s+(.+)$/);
      if (heading) {
        const cleaned = heading[1]
          .replace(/[*_`~[\]]/g, '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 120);
        if (cleaned) return cleaned;
      }
    }
  }
  const stem = filename.slice(0, filename.length - ext.length).replace(/[-_]+/g, ' ').trim();
  return (stem || filename).slice(0, 120);
}

/**
 * Parses an uploaded .md, .txt, or .pdf document into normalized prompt-safe text & metadata.
 */
export async function parseReferenceDocument({ filename, buffer, text, execFileFn, env = process.env } = {}) {
  const cleanName = sanitizeDocumentFilename(filename);
  const ext = extname(cleanName).toLowerCase();
  const kind = ext === '.pdf' ? 'pdf' : (ext === '.txt' ? 'txt' : 'md');

  let buf = null;
  if (Buffer.isBuffer(buffer)) buf = buffer;
  else if (buffer instanceof Uint8Array) buf = Buffer.from(buffer);
  else if (kind !== 'pdf' && typeof text === 'string') buf = Buffer.from(text, 'utf8');
  else throw makeError(kind === 'pdf' ? 'Envie os bytes binários do arquivo PDF.' : 'Conteúdo do arquivo ausente.', 400);

  if (buf.byteLength === 0) {
    throw makeError('O arquivo enviado está vazio.', 400);
  }
  if (buf.byteLength > MAX_UPLOAD_BYTES) {
    throw makeError(`Arquivo excede o limite de ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB.`, 413);
  }

  let extractedText = '';
  let extractor = 'utf8';
  let pageCount = null;

  if (kind === 'pdf') {
    const pdfRes = await extractPdfText(buf, { execFileFn, env });
    extractedText = pdfRes.text;
    extractor = pdfRes.extractor;
    pageCount = pdfRes.pageCount ?? null;
  } else {
    if (buf.includes(0)) {
      throw makeError('Arquivo de texto inválido (contém bytes nulos / conteúdo binário).', 400);
    }
    extractedText = cleanExtractedText(buf.toString('utf8'));
    if (!extractedText) {
      throw makeError('O arquivo está vazio após limpeza de texto.', 400);
    }
  }

  const safeText = neutralizeBoundaryTags(extractedText);
  const originalChars = safeText.length;
  const truncated = originalChars > MAX_EXTRACTED_CHARS_PER_DOC;
  const storedText = truncated ? safeText.slice(0, MAX_EXTRACTED_CHARS_PER_DOC).trimEnd() : safeText;
  const extractedChars = storedText.length;
  const suggestedTitle = deriveSuggestedTitle(cleanName, ext, storedText);

  return {
    filename: cleanName,
    ext,
    kind,
    sizeBytes: buf.byteLength,
    originalChars,
    extractedChars,
    truncated,
    pageCount,
    extractor,
    suggestedTitle,
    preview: storedText.slice(0, 400),
    text: storedText,
  };
}

/**
 * Formats attached reference documents into a bounded block for planner or executor prompts.
 */
export function formatReferenceDocumentsForPrompt(docs, { maxChars, forPlanner = false } = {}) {
  if (!Array.isArray(docs) || docs.length === 0) return '';
  const budget = Number.isInteger(maxChars) && maxChars > 0
    ? maxChars
    : (forPlanner ? MAX_PLANNER_CONTEXT_CHARS : MAX_TOTAL_CONTEXT_CHARS);

  const validDocs = docs.filter(d => d && typeof d.text === 'string' && d.text.trim().length > 0);
  if (validDocs.length === 0) return '';

  const buildHeader = doc => {
    const kindLabel = String(doc.kind ?? 'doc').toUpperCase();
    const meta = doc.kind === 'video'
      ? [
          'VIDEO',
          ...(Number.isFinite(doc.video?.durationSec) ? [`${Math.round(doc.video.durationSec)}s`] : []),
          ...(doc.pageCount ? [`${doc.pageCount} cenas`] : []),
          `${doc.extractedChars ?? doc.text.length} caracteres`,
        ].join(', ')
      : [
          kindLabel,
          `${doc.extractedChars ?? doc.text.length} caracteres`,
          ...(doc.pageCount ? [`${doc.pageCount} págs`] : []),
        ].join(', ');
    return `### ${doc.filename} (${meta})\n`;
  };

  const fullBlocks = validDocs.map(doc => `${buildHeader(doc)}${doc.text.trim()}`);
  const joinedFull = fullBlocks.join('\n\n');
  if (joinedFull.length <= budget) {
    return joinedFull;
  }

  // Fair per-document budget while preserving header + readable content slice.
  const separatorOverhead = (validDocs.length - 1) * 2;
  const perDocBudget = Math.max(240, Math.floor((budget - separatorOverhead) / validDocs.length));
  const outBlocks = [];

  for (const doc of validDocs) {
    const header = buildHeader(doc);
    const body = doc.text.trim();
    if (header.length + body.length <= perDocBudget) {
      outBlocks.push(`${header}${body}`);
      continue;
    }
    const footer = `\n[... trecho truncado: exibindo ${Math.max(0, perDocBudget - header.length - 70)} de ${body.length} caracteres ...]`;
    const allowBody = Math.max(80, perDocBudget - header.length - footer.length);
    const actualFooter = `\n[... trecho truncado: exibindo ${Math.min(allowBody, body.length)} de ${body.length} caracteres ...]`;
    outBlocks.push(`${header}${body.slice(0, allowBody).trimEnd()}${actualFooter}`);
  }

  const combined = outBlocks.join('\n\n');
  return combined.length > budget ? combined.slice(0, budget).trimEnd() : combined;
}
