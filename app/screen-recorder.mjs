import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const DEFAULT_REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const DEFAULT_RECORDER_SCRIPT = resolve(DEFAULT_REPO_ROOT, 'scripts', 'desktop', 'screen_recorder.py');

function makeError(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

export function createScreenRecorder({
  dataDir,
  env = process.env,
  repoRoot = DEFAULT_REPO_ROOT,
  recorderScript = DEFAULT_RECORDER_SCRIPT,
  platform = process.platform,
  execFileFn = execFileAsync,
  spawnFn = spawn,
} = {}) {
  let active = null;
  let cachedCaps = null;

  async function probeCapabilities({ refresh = false } = {}) {
    if (cachedCaps && !refresh) return cachedCaps;

    if (platform === 'linux') {
      const py = env.ECHOFLOW_PYTHON ?? '/usr/bin/python3';
      const hasSynthetic = env.ECHOFLOW_RECORDER_TEST_SYNTHETIC === '1';
      const hasDisplay = Boolean(env.WAYLAND_DISPLAY || env.DISPLAY);
      if (!existsSync(recorderScript)) {
        cachedCaps = {
          nativeAvailable: false,
          platform,
          reason: 'Script screen_recorder.py não encontrado.',
        };
        return cachedCaps;
      }
      if (!hasSynthetic && !hasDisplay) {
        cachedCaps = {
          nativeAvailable: false,
          platform,
          reason: 'Sem sessão gráfica ativa (WAYLAND_DISPLAY / DISPLAY).',
        };
        return cachedCaps;
      }
      try {
        const probeCode = [
          'import json, gi',
          'gi.require_version("Gst", "1.0")',
          'from gi.repository import Gst',
          'Gst.init(None)',
          'has_x264 = Gst.ElementFactory.find("x264enc") is not None and Gst.ElementFactory.find("mp4mux") is not None',
          'has_vp8 = (Gst.ElementFactory.find("vp8enc") is not None or Gst.ElementFactory.find("vp9enc") is not None) and Gst.ElementFactory.find("webmmux") is not None',
          'has_audio = any(Gst.ElementFactory.find(n) is not None for n in ("pulsesrc", "pipewiresrc", "autoaudiosrc"))',
          'print(json.dumps({"ok": bool(has_x264 or has_vp8), "format": "mp4" if has_x264 else ("webm" if has_vp8 else None), "hasAudioSource": has_audio}))',
        ].join('; ');
        const { stdout } = await execFileFn(py, ['-B', '-c', probeCode], { env, timeout: 4000 });
        const parsed = JSON.parse(String(stdout ?? '').trim() || '{}');
        cachedCaps = parsed.ok
          ? {
              nativeAvailable: true,
              platform,
              backend: hasSynthetic ? 'synthetic' : (env.WAYLAND_DISPLAY ? 'wayland-portal' : 'x11'),
              preferredFormat: parsed.format || 'mp4',
              audioSupported: Boolean(parsed.hasAudioSource),
            }
          : {
              nativeAvailable: false,
              platform,
              reason: 'Plugins GStreamer (x264enc/mp4mux ou vp8enc/webmmux) ausentes.',
            };
        return cachedCaps;
      } catch (err) {
        cachedCaps = {
          nativeAvailable: false,
          platform,
          reason: `GStreamer/PyGObject indisponível (${String(err?.message ?? err)}).`,
        };
        return cachedCaps;
      }
    }

    if (platform === 'win32' || platform === 'darwin') {
      try {
        await execFileFn('ffmpeg', ['-version'], { env, timeout: 3000 });
        cachedCaps = {
          nativeAvailable: true,
          platform,
          backend: 'ffmpeg',
          preferredFormat: 'mp4',
          audioSupported: false,
        };
        return cachedCaps;
      } catch {
        cachedCaps = {
          nativeAvailable: false,
          platform,
          reason: 'Instale ffmpeg no PATH ou grave usando o compartilhamento do navegador.',
        };
        return cachedCaps;
      }
    }

    cachedCaps = {
      nativeAvailable: false,
      platform,
      reason: `Gravação nativa não suportada em ${platform}; use anexo de vídeo ou navegador.`,
    };
    return cachedCaps;
  }

  function getStatus() {
    if (!active) {
      return {
        recording: false,
        status: 'idle',
        recordingId: null,
        startedAt: null,
        elapsedMs: 0,
      };
    }
    return {
      recording: true,
      status: active.status,
      recordingId: active.id,
      startedAt: active.startedAt,
      elapsedMs: Math.max(0, Date.now() - active.startedAtMs),
      monitor: active.monitor,
      hasAudio: Boolean(active.hasAudio),
      audioNote: active.audioNote ?? null,
      taskName: active.taskName,
      extraGoal: active.extraGoal,
      autoSaveTask: active.autoSaveTask,
      harness: active.harness,
      backend: active.backend ?? null,
      format: active.format ?? 'mp4',
      outputPath: active.outputPath ?? null,
    };
  }

  async function start({
    monitor = 0,
    audio = true,
    fps = 15,
    taskName = '',
    extraGoal = '',
    autoSaveTask = true,
    harness = '',
    synthetic = false,
  } = {}) {
    if (active) {
      throw makeError('Já existe uma gravação de tela em andamento.', 409);
    }
    const caps = await probeCapabilities();
    if (!caps.nativeAvailable) {
      throw makeError(caps.reason || 'Gravação nativa de tela indisponível neste ambiente.', 400);
    }

    const id = `rec-${Date.now()}-${randomBytes(3).toString('hex')}`;
    const dir = resolve(dataDir, 'recordings', id);
    await mkdir(dir, { recursive: true });
    const baseOutput = resolve(dir, 'recording');
    const cleanMonitor = Number.isInteger(monitor) && monitor >= 0 ? monitor : 0;
    const cleanFps = Math.max(5, Math.min(30, Number.parseInt(String(fps ?? 15), 10) || 15));
    const wantAudio = Boolean(audio);

    if (platform === 'linux') {
      const py = env.ECHOFLOW_PYTHON ?? '/usr/bin/python3';
      const args = [
        '-B',
        recorderScript,
        '--output', baseOutput,
        '--monitor', String(cleanMonitor),
        '--fps', String(cleanFps),
        '--audio', wantAudio ? '1' : '0',
        ...(synthetic || env.ECHOFLOW_RECORDER_TEST_SYNTHETIC === '1' ? ['--synthetic', '1'] : []),
      ];
      const proc = spawnFn(py, args, {
        cwd: repoRoot,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const rl = createInterface({ input: proc.stdout });
      let stderrBuf = '';
      proc.stderr?.on('data', d => { stderrBuf = (stderrBuf + String(d)).slice(-8000); });

      const started = await new Promise((resolveStart, rejectStart) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          try { proc.kill('SIGKILL'); } catch {}
          rejectStart(makeError('Timeout aguardando autorização ou início da gravação de tela.', 408));
        }, 55_000);
        timer.unref?.();

        const onLine = line => {
          if (settled) return;
          const trimmed = String(line ?? '').trim();
          if (!trimmed) return;
          let msg;
          try { msg = JSON.parse(trimmed); } catch { return; }
          if (msg.event === 'started' && msg.ok) {
            settled = true;
            clearTimeout(timer);
            resolveStart(msg);
          } else if (msg.ok === false || msg.event === 'error') {
            settled = true;
            clearTimeout(timer);
            rejectStart(makeError(msg.error || 'Falha ao iniciar gravação.', 400));
          }
        };
        rl.on('line', onLine);
        proc.once('error', err => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          rejectStart(makeError(`Falha ao executar gravador: ${String(err?.message ?? err)}`, 500));
        });
        proc.once('close', code => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          rejectStart(makeError(stderrBuf.trim() || `Gravador encerrou inesperadamente (código ${code ?? '?'}).`, 500));
        });
      }).catch(async err => {
        try { rl.close(); } catch {}
        await rm(dir, { recursive: true, force: true }).catch(() => {});
        throw err;
      });

      const stopWaiters = [];
      let finishedEvent = null;
      let finishError = null;
      let processClosed = false;

      rl.on('line', line => {
        const trimmed = String(line ?? '').trim();
        if (!trimmed) return;
        try {
          const msg = JSON.parse(trimmed);
          if (msg.event === 'stopped' && msg.ok) {
            finishedEvent = msg;
          } else if (msg.event === 'error' || msg.ok === false) {
            finishError = makeError(msg.error || 'Erro durante a gravação de tela.', 500);
          }
        } catch {
          // Ignore non-JSON log lines.
        }
      });

      proc.once('close', code => {
        processClosed = true;
        if (!finishedEvent && !finishError && code !== 0 && code !== null) {
          finishError = makeError(stderrBuf.trim() || `Gravador encerrou com código ${code}.`, 500);
        }
        while (stopWaiters.length > 0) {
          const w = stopWaiters.shift();
          w();
        }
      });

      active = {
        id,
        dir,
        baseOutput,
        status: 'recording',
        monitor: started.monitor ?? cleanMonitor,
        audio: wantAudio,
        hasAudio: Boolean(started.hasAudio),
        audioNote: started.audioNote ?? null,
        fps: cleanFps,
        taskName: String(taskName ?? '').trim(),
        extraGoal: String(extraGoal ?? '').trim(),
        autoSaveTask: autoSaveTask !== false,
        harness: String(harness ?? '').trim(),
        backend: started.backend ?? caps.backend,
        format: started.format ?? 'mp4',
        mimeType: started.mimeType ?? 'video/mp4',
        outputPath: started.outputPath,
        startedAt: new Date().toISOString(),
        startedAtMs: Date.now(),
        proc,
        rl,
        async waitStop() {
          if (!processClosed) {
            await new Promise((resolveWait, rejectWait) => {
              const t = setTimeout(() => {
                try { proc.kill('SIGTERM'); } catch {}
                setTimeout(() => {
                  try { proc.kill('SIGKILL'); } catch {}
                  rejectWait(makeError('Timeout aguardando finalização do arquivo gravado.', 500));
                }, 2500).unref?.();
              }, 10_000);
              t.unref?.();
              stopWaiters.push(() => {
                clearTimeout(t);
                resolveWait();
              });
            });
          }
          try { rl.close(); } catch {}
          if (finishError && !finishedEvent) throw finishError;
          if (!finishedEvent) {
            const info = await stat(started.outputPath).catch(() => null);
            if (!info || info.size <= 0) {
              throw makeError('A gravação foi encerrada sem gerar arquivo de vídeo válido.', 500);
            }
            return {
              outputPath: started.outputPath,
              durationSec: roundTwo((Date.now() - this.startedAtMs) / 1000),
              sizeBytes: info.size,
              format: this.format,
              mimeType: this.mimeType,
              hasAudio: this.hasAudio,
              width: started.width || 0,
              height: started.height || 0,
              backend: this.backend,
            };
          }
          return finishedEvent;
        },
      };

      return getStatus();
    }

    // Windows / macOS ffmpeg path
    const outputPath = `${baseOutput}.mp4`;
    const ffArgs = platform === 'win32'
      ? ['-y', '-f', 'gdigrab', '-framerate', String(cleanFps), '-i', 'desktop', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', outputPath]
      : ['-y', '-f', 'avfoundation', '-framerate', String(cleanFps), '-i', '1:none', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', outputPath];

    const proc = spawnFn('ffmpeg', ffArgs, { cwd: repoRoot, env, stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
    let ffErr = '';
    proc.stderr?.on('data', d => { ffErr = (ffErr + String(d)).slice(-8000); });
    await new Promise((resStart, rejStart) => {
      let done = false;
      const t = setTimeout(() => {
        if (done) return;
        done = true;
        resStart();
      }, 800);
      proc.once('error', err => {
        if (done) return;
        done = true;
        clearTimeout(t);
        rejStart(makeError(`Falha ao iniciar ffmpeg: ${String(err?.message ?? err)}`, 500));
      });
      proc.once('close', code => {
        if (done) return;
        done = true;
        clearTimeout(t);
        rejStart(makeError(ffErr.trim() || `ffmpeg encerrou antes de gravar (código ${code ?? '?'}).`, 500));
      });
    }).catch(async err => {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      throw err;
    });

    active = {
      id,
      dir,
      baseOutput,
      status: 'recording',
      monitor: cleanMonitor,
      audio: false,
      hasAudio: false,
      audioNote: null,
      fps: cleanFps,
      taskName: String(taskName ?? '').trim(),
      extraGoal: String(extraGoal ?? '').trim(),
      autoSaveTask: autoSaveTask !== false,
      harness: String(harness ?? '').trim(),
      backend: 'ffmpeg',
      format: 'mp4',
      mimeType: 'video/mp4',
      outputPath,
      startedAt: new Date().toISOString(),
      startedAtMs: Date.now(),
      proc,
      async waitStop() {
        await new Promise(resolveExit => {
          const timer = setTimeout(() => {
            try { proc.kill('SIGTERM'); } catch {}
            setTimeout(resolveExit, 1000).unref?.();
          }, 8000);
          timer.unref?.();
          proc.once('close', () => {
            clearTimeout(timer);
            resolveExit();
          });
          try { proc.stdin.write('q\n'); } catch {}
        });
        const info = await stat(outputPath).catch(() => null);
        if (!info || info.size <= 0) {
          throw makeError('ffmpeg finalizou sem gerar arquivo MP4 válido.', 500);
        }
        return {
          outputPath,
          durationSec: roundTwo((Date.now() - this.startedAtMs) / 1000),
          sizeBytes: info.size,
          format: 'mp4',
          mimeType: 'video/mp4',
          hasAudio: false,
          width: 0,
          height: 0,
          backend: 'ffmpeg',
        };
      },
    };
    return getStatus();
  }

  async function stop() {
    if (!active) {
      throw makeError('Nenhuma gravação em andamento para encerrar.', 409);
    }
    if (active.status === 'stopping' && active.stopPromise) {
      return active.stopPromise;
    }
    const rec = active;
    rec.status = 'stopping';
    rec.stopPromise = (async () => {
      try {
        if (platform === 'linux' && rec.proc?.stdin?.writable) {
          rec.proc.stdin.write(`${JSON.stringify({ action: 'stop' })}\n`);
        }
        const stopped = await rec.waitStop();
        return {
          recordingId: rec.id,
          dir: rec.dir,
          taskName: rec.taskName,
          extraGoal: rec.extraGoal,
          autoSaveTask: rec.autoSaveTask,
          harness: rec.harness,
          startedAt: rec.startedAt,
          ...stopped,
        };
      } finally {
        if (active?.id === rec.id) active = null;
      }
    })();
    return rec.stopPromise;
  }

  async function cancel() {
    if (!active) return { cancelled: false };
    const rec = active;
    active = null;
    try {
      if (platform === 'linux' && rec.proc?.stdin?.writable) {
        rec.proc.stdin.write(`${JSON.stringify({ action: 'cancel' })}\n`);
      } else {
        rec.proc?.kill('SIGTERM');
      }
      await new Promise(r => {
        const t = setTimeout(() => {
          try { rec.proc?.kill('SIGKILL'); } catch {}
          r();
        }, 2500);
        t.unref?.();
        rec.proc?.once('close', () => {
          clearTimeout(t);
          r();
        });
      });
    } finally {
      try { rec.rl?.close(); } catch {}
      await rm(rec.dir, { recursive: true, force: true }).catch(() => {});
    }
    return { cancelled: true, id: rec.id };
  }

  async function close() {
    if (active) {
      await cancel().catch(() => {});
    }
  }

  return {
    probeCapabilities,
    getStatus,
    start,
    stop,
    cancel,
    close,
  };
}

function roundTwo(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}
