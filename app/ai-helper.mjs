import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { resolveHarnessBinary } from '../scripts/claude-desktop-autonomous.mjs';
import { createMotor, ImageHistoryBuffer, parseDecision } from '../scripts/fast-run.mjs';
import { resolveBinInvocation } from '../scripts/harness-run.mjs';
import { parseJsonlSafe } from '../scripts/jsonl.mjs';

function runProcessText(command, args, { cwd, env, shell = false, stdinText, timeoutMs = 15_000 }) {
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    const child = spawn(command, args, {
      cwd,
      env,
      shell,
      stdio: [stdinText !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', d => { stdout = (stdout + d).slice(-128_000); });
    child.stderr?.on('data', d => { stderr = (stderr + d).slice(-16_000); });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill('SIGKILL'); } catch {}
      rejectPromise(new Error(`Timeout após ${Math.round(timeoutMs / 1000)}s aguardando resposta do motor.`));
    }, timeoutMs);
    timer.unref?.();
    if (stdinText !== undefined && child.stdin) {
      child.stdin.on('error', () => {});
      child.stdin.end(stdinText);
    }
    child.on('error', err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectPromise(err);
    });
    child.on('close', code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolvePromise({ stdout, stderr });
      else rejectPromise(new Error(stderr.trim() || stdout.trim() || `Processo encerrou com código ${code}`));
    });
  });
}

export function extractTextFromJsonl(eventsOutput) {
  const events = parseJsonlSafe(eventsOutput);
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i];
    if (ev?.type === 'item.completed' && ev?.item?.type === 'agent_message' && typeof ev.item.text === 'string') {
      return ev.item.text;
    }
    if (ev?.type === 'result' && typeof ev?.result === 'string') {
      return ev.result;
    }
    if (ev?.type === 'result' && typeof ev?.result?.text === 'string') {
      return ev.result.text;
    }
    if (ev?.type === 'assistant' && Array.isArray(ev?.message?.content)) {
      const txt = ev.message.content.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n');
      if (txt.trim()) return txt;
    }
  }
  return eventsOutput;
}

/**
 * Executes a single isolated text-only JSON turn on the chosen engine (NO desktop/browser/shell tools).
 */
export async function runTextJsonTurn({
  engine,
  system,
  prompt,
  env = process.env,
  toolsDir,
  acpHost = null,
  timeoutMs = 35_000,
  maxTokens = 1200,
  fetchImpl = fetch,
}) {
  if (['local', 'openai', 'anthropic'].includes(engine)) {
    const motor = createMotor(engine, { env, fetchImpl, maxTokens });
    const buffer = new ImageHistoryBuffer({ keep: 1, compactAt: 2 });
    buffer.addObservation({ text: prompt });
    const out = await motor.infer(buffer, system, AbortSignal.timeout(timeoutMs));
    const data = parseDecision(out.text);
    return { ok: true, engine, model: motor.model, data, rawText: out.text };
  }

  const workDir = await mkdtemp(join(tmpdir(), 'echoflow-text-turn-'));
  const combinedPrompt = `${system}\n\n${prompt}\n\nResponda EXCLUSIVAMENTE com um único objeto JSON válido, sem markdown extra.`;

  try {
    if (engine === 'claude') {
      const { command: bin } = resolveHarnessBinary('claude', { env, toolsDir });
      const inv = resolveBinInvocation(bin, [
        '-p', combinedPrompt,
        '--tools', '',
        '--strict-mcp-config',
        '--permission-mode', 'dontAsk',
        '--no-session-persistence',
        '--output-format', 'text',
        '--model', env.ECHOFLOW_CLAUDE_MODEL || 'haiku',
      ]);
      const res = await runProcessText(inv.command, inv.args, { cwd: workDir, env, shell: inv.shell, timeoutMs });
      const data = parseDecision(res.stdout);
      return { ok: true, engine, model: env.ECHOFLOW_CLAUDE_MODEL || 'haiku', data, rawText: res.stdout };
    }

    if (engine === 'codex') {
      const { command: bin } = resolveHarnessBinary('codex', { env, toolsDir });
      const args = [
        'exec',
        '--ignore-user-config',
        '--ephemeral',
        '--json',
        '--skip-git-repo-check',
        '--sandbox', 'read-only',
        '--disable', 'shell_tool',
        '--disable', 'multi_agent',
        '-C', workDir,
        '-c', `model_reasoning_effort=${JSON.stringify(env.ECHOFLOW_TEXT_REASONING_EFFORT || 'low')}`,
        ...(env.ECHOFLOW_CODEX_MODEL ? ['-c', `model=${JSON.stringify(env.ECHOFLOW_CODEX_MODEL)}`] : []),
        '-',
      ];
      const inv = resolveBinInvocation(bin, args);
      const res = await runProcessText(inv.command, inv.args, {
        cwd: workDir,
        env,
        shell: inv.shell,
        stdinText: combinedPrompt,
        timeoutMs,
      });
      const text = extractTextFromJsonl(res.stdout);
      const data = parseDecision(text);
      return { ok: true, engine, model: env.ECHOFLOW_CODEX_MODEL || null, data, rawText: text };
    }

    if (engine === 'agy') {
      if (acpHost) {
        const r = await acpHost.runTask({
          cwd: workDir,
          mcpServers: [],
          model: env.ECHOFLOW_AGY_MODEL || null,
          effort: 'low',
          prompt: combinedPrompt,
          timeoutMs,
        });
        const text = (typeof r.finalText === 'string' && r.finalText.trim())
          ? r.finalText
          : extractTextFromJsonl(r.eventsOutput);
        const data = parseDecision(text);
        return { ok: true, engine, model: r.modelId ?? env.ECHOFLOW_AGY_MODEL ?? null, data, rawText: text };
      }
      const { command: bin } = resolveHarnessBinary('agy', { env, toolsDir });
      const inv = resolveBinInvocation(bin, [
        '-p', combinedPrompt,
        '--output-format', 'stream-json',
        '--effort', 'low',
        ...(env.ECHOFLOW_AGY_MODEL ? ['--model', env.ECHOFLOW_AGY_MODEL] : []),
      ]);
      const res = await runProcessText(inv.command, inv.args, { cwd: workDir, env, shell: inv.shell, timeoutMs });
      const text = extractTextFromJsonl(res.stdout);
      const data = parseDecision(text);
      return { ok: true, engine, model: env.ECHOFLOW_AGY_MODEL || null, data, rawText: text };
    }

    throw new Error(`Motor não suportado para chamada textual: ${engine}`);
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

function guessImageMime(filePath) {
  const ext = extname(String(filePath ?? '')).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return 'image/jpeg';
}

/**
 * Executes an isolated multimodal (text + images) JSON turn when supported by the engine,
 * falling back cleanly to `runTextJsonTurn` for text-only engines or unavailable image inputs.
 */
export async function runVisionJsonTurn({
  engine,
  system,
  prompt,
  imagePaths = [],
  env = process.env,
  toolsDir,
  acpHost = null,
  timeoutMs = 60_000,
  maxTokens = 1600,
  fetchImpl = fetch,
}) {
  const validImages = [...new Set((Array.isArray(imagePaths) ? imagePaths : []).map(p => String(p ?? '').trim()).filter(Boolean))]
    .filter(p => existsSync(p))
    .slice(0, 6);

  if (validImages.length === 0) {
    return runTextJsonTurn({ engine, system, prompt, env, toolsDir, acpHost, timeoutMs, maxTokens, fetchImpl });
  }

  if (['local', 'openai', 'anthropic'].includes(engine)) {
    const imgs = await Promise.all(
      validImages.map(async p => ({
        data: (await readFile(p)).toString('base64'),
        mimeType: guessImageMime(p),
      })),
    );
    const motor = createMotor(engine, { env, fetchImpl, maxTokens });
    const buffer = new ImageHistoryBuffer({
      keep: Math.max(2, imgs.length),
      compactAt: Math.max(4, imgs.length + 2),
    });
    buffer.addObservation({ text: prompt, images: imgs });
    const out = await motor.infer(buffer, system, AbortSignal.timeout(timeoutMs));
    const data = parseDecision(out.text);
    return { ok: true, engine, model: motor.model, data, rawText: out.text, usedVision: true };
  }

  const combinedPrompt = `${system}\n\n${prompt}\n\nResponda EXCLUSIVAMENTE com um único objeto JSON válido, sem markdown extra.`;

  if (engine === 'codex') {
    const workDir = await mkdtemp(join(tmpdir(), 'echoflow-vision-turn-'));
    try {
      const { command: bin } = resolveHarnessBinary('codex', { env, toolsDir });
      const args = [
        'exec',
        '--ignore-user-config',
        '--ephemeral',
        '--json',
        '--skip-git-repo-check',
        '--sandbox', 'read-only',
        '--disable', 'shell_tool',
        '--disable', 'multi_agent',
        '-C', workDir,
        '-c', `model_reasoning_effort=${JSON.stringify(env.ECHOFLOW_TEXT_REASONING_EFFORT || 'low')}`,
        ...(env.ECHOFLOW_CODEX_MODEL ? ['-c', `model=${JSON.stringify(env.ECHOFLOW_CODEX_MODEL)}`] : []),
        ...validImages.flatMap(p => ['-i', p]),
        '-',
      ];
      const inv = resolveBinInvocation(bin, args);
      const res = await runProcessText(inv.command, inv.args, {
        cwd: workDir,
        env,
        shell: inv.shell,
        stdinText: combinedPrompt,
        timeoutMs,
      });
      const text = extractTextFromJsonl(res.stdout);
      const data = parseDecision(text);
      return { ok: true, engine, model: env.ECHOFLOW_CODEX_MODEL || null, data, rawText: text, usedVision: true };
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  if (engine === 'agy' && acpHost) {
    const workDir = await mkdtemp(join(tmpdir(), 'echoflow-vision-agy-'));
    try {
      const imgs = await Promise.all(
        validImages.map(async p => ({
          data: (await readFile(p)).toString('base64'),
          mimeType: guessImageMime(p),
        })),
      );
      const r = await acpHost.runTask({
        cwd: workDir,
        mcpServers: [],
        model: env.ECHOFLOW_AGY_MODEL || null,
        effort: 'low',
        prompt: combinedPrompt,
        images: imgs,
        timeoutMs,
      });
      const text = (typeof r.finalText === 'string' && r.finalText.trim())
        ? r.finalText
        : extractTextFromJsonl(r.eventsOutput);
      const data = parseDecision(text);
      return { ok: true, engine, model: r.modelId ?? env.ECHOFLOW_AGY_MODEL ?? null, data, rawText: text, usedVision: true };
    } catch {
      // Fallback to text+OCR turn if ACP runtime rejects inline images.
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  return runTextJsonTurn({ engine, system, prompt, env, toolsDir, acpHost, timeoutMs, maxTokens, fetchImpl });
}
