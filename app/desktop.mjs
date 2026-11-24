import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyAppConfigToEnv,
  augmentProcessPath,
  defaultConfigPath,
  ensureBootstrap,
  findAppBrowser,
  loadAppConfig,
} from './env-setup.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));

export function parseDesktopArgs(argv = process.argv.slice(2)) {
  const opts = {
    port: undefined,
    noWindow: false,
    noBootstrap: false,
    printUrl: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--port') {
      const next = argv[++i];
      const parsed = Number.parseInt(next ?? '', 10);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
        throw new Error(`Porta inválida para --port: ${next ?? ''}`);
      }
      opts.port = parsed;
    } else if (arg === '--no-window' || arg === '--server-only') {
      opts.noWindow = true;
    } else if (arg === '--no-bootstrap') {
      opts.noBootstrap = true;
    } else if (arg === '--print-url') {
      opts.printUrl = true;
    } else if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else {
      throw new Error(`Argumento desconhecido: ${arg}`);
    }
  }
  return opts;
}

function openWithSystemDefault(url) {
  try {
    if (process.platform === 'win32') {
      const child = spawn('cmd.exe', ['/c', 'start', '', url], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
      return true;
    }
    const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
    const child = spawn(opener, [url], { detached: true, stdio: 'ignore' });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export async function launchDesktopApp(argv = process.argv.slice(2)) {
  const opts = parseDesktopArgs(argv);
  if (opts.help) {
    console.log('Uso: node app/desktop.mjs [--port N] [--no-window] [--no-bootstrap] [--print-url]');
    return;
  }

  augmentProcessPath({ repoRoot: REPO_ROOT });
  const cfg = loadAppConfig(defaultConfigPath(REPO_ROOT));
  if (cfg.extraPathDirs?.length) {
    augmentProcessPath({ repoRoot: REPO_ROOT, extraDirs: cfg.extraPathDirs });
  }
  applyAppConfigToEnv(cfg, process.env);

  if (!opts.noBootstrap) {
    ensureBootstrap({
      repoRoot: REPO_ROOT,
      onStatus: msg => console.log(`[EchoFlow] ${msg}`),
    });
  }

  const { createAppServer } = await import('./server.mjs');
  let app = createAppServer({
    ...(opts.port !== undefined ? { port: opts.port } : {}),
  });
  try {
    await app.start();
  } catch (error) {
    if (error?.code === 'EADDRINUSE' && opts.port === undefined) {
      app = createAppServer({ port: 0 });
      await app.start();
    } else {
      throw error;
    }
  }

  console.log(`EchoFlow App pronto em:\n  ${app.url}\n`);
  console.log('Ligado exclusivamente em 127.0.0.1 com token aleatório por sessão.');
  if (opts.printUrl) console.log(app.url);

  let browserChild = null;
  let profileDir = null;
  let shuttingDown = false;

  const cleanup = async (exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (browserChild && browserChild.exitCode === null && !browserChild.killed) {
      try { browserChild.kill('SIGTERM'); } catch {}
    }
    await app.close().catch(() => {});
    if (profileDir) {
      try { rmSync(profileDir, { recursive: true, force: true }); } catch {}
    }
    process.exit(exitCode);
  };

  process.on('SIGINT', () => cleanup(0));
  process.on('SIGTERM', () => cleanup(0));

  if (opts.noWindow) {
    console.log('Modo servidor (--no-window). Pressione Ctrl+C para encerrar.');
    return;
  }

  const browser = await findAppBrowser({ env: process.env });
  if (!browser) {
    console.log('Nenhum navegador Chromium/Edge/Chrome detectado para modo janela nativa; abrindo no navegador padrão.');
    openWithSystemDefault(app.url);
    console.log('Pressione Ctrl+C para encerrar o servidor.');
    return;
  }

  profileDir = mkdtempSync(join(tmpdir(), 'echoflow-app-'));
  const browserArgs = [
    `--app=${app.url}`,
    `--user-data-dir=${profileDir}`,
    '--window-size=1320,880',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=Translate',
    ...(process.platform !== 'win32' ? ['--ozone-platform-hint=auto', '--class=EchoFlow'] : []),
  ];

  console.log(`Abrindo janela do EchoFlow (${browser.name}). Feche a janela ou pressione Ctrl+C para encerrar.`);
  let browserSpawnFailed = false;
  browserChild = spawn(browser.command, browserArgs, {
    stdio: 'ignore',
    detached: false,
  });

  browserChild.on('error', err => {
    browserSpawnFailed = true;
    console.error(`Falha ao abrir janela do aplicativo (${browser.name}): ${err?.message ?? err}`);
    openWithSystemDefault(app.url);
  });

  browserChild.on('close', () => {
    if (!browserSpawnFailed) cleanup(0);
  });
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  launchDesktopApp().catch(err => {
    console.error(`Falha ao iniciar EchoFlow App: ${err?.message ?? err}`);
    process.exit(1);
  });
}
