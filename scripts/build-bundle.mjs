import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const DEFAULT_REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));

const RUNTIME_SCRIPT_FILES = [
  'scripts/acceptance-server.mjs',
  'scripts/acp-client.mjs',
  'scripts/claude-desktop-autonomous.mjs',
  'scripts/desktop-autonomous-scenario.mjs',
  'scripts/fast-run.mjs',
  'scripts/grade-autonomous.mjs',
  'scripts/grade-harness-desktop.mjs',
  'scripts/harness-autonomous.mjs',
  'scripts/harness-config.mjs',
  'scripts/harness-run.mjs',
  'scripts/jsonl.mjs',
  'scripts/orchestrator.mjs',
  'scripts/stagnation.mjs',
  'scripts/task.mjs',
  'scripts/virtual-memory.mjs',
];

const RUNTIME_SCRIPT_DIRS = [
  'scripts/desktop',
  'scripts/executor',
  'scripts/grounding',
];

const RUNTIME_APP_FILES = [
  'app/desktop.mjs',
  'app/native-window.py',
  'app/env-setup.mjs',
  'app/ai-helper.mjs',
  'app/memory-store.mjs',
  'app/document-parser.mjs',
  'app/video-analyzer.mjs',
  'app/screen-recorder.mjs',
  'app/prompt-adapter.mjs',
  'app/setup-assistant.mjs',
  'app/server.mjs',
  'app/index.html',
  'app/app.js',
  'app/styles.css',
  'app/icon.svg',
  'app/icon.png',
  'app/backdrop.svg',
];

export function createRuntimePackageManifest(pkg) {
  return {
    name: pkg.name ?? 'echoflow-mcp',
    version: pkg.version ?? '0.2.0',
    private: true,
    type: 'module',
    engines: pkg.engines ?? { node: '>=20' },
    scripts: {
      start: 'node dist/index.js',
      app: 'node app/desktop.mjs',
      'app:server': 'node app/desktop.mjs --no-window',
    },
    dependencies: pkg.dependencies ?? {},
  };
}

export async function buildStandaloneBundle({
  repoRoot = DEFAULT_REPO_ROOT,
  outDir = resolve(repoRoot, 'artifacts', 'dist-bundle'),
  embedNode = false,
  nodeBin = process.execPath,
  skipNpmInstall = false,
  platform = process.platform,
} = {}) {
  const pkgPath = resolve(repoRoot, 'package.json');
  const distDir = resolve(repoRoot, 'dist');
  if (!existsSync(resolve(distDir, 'index.js'))) {
    throw new Error('dist/index.js não encontrado. Execute "npm run build" antes de gerar o pacote.');
  }

  const pkg = JSON.parse(await readFile(pkgPath, 'utf8'));
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });

  await cp(distDir, resolve(outDir, 'dist'), { recursive: true });
  await mkdir(resolve(outDir, 'app'), { recursive: true });
  for (const rel of RUNTIME_APP_FILES) {
    const src = resolve(repoRoot, rel);
    if (existsSync(src)) await copyFile(src, resolve(outDir, rel));
  }

  await mkdir(resolve(outDir, 'scripts', 'desktop'), { recursive: true });
  for (const rel of RUNTIME_SCRIPT_FILES) {
    const src = resolve(repoRoot, rel);
    if (existsSync(src)) await copyFile(src, resolve(outDir, rel));
  }
  for (const relDir of RUNTIME_SCRIPT_DIRS) {
    const srcDir = resolve(repoRoot, relDir);
    if (existsSync(srcDir)) {
      await mkdir(resolve(outDir, relDir), { recursive: true });
      await cp(srcDir, resolve(outDir, relDir), { recursive: true });
    }
  }
  const acceptanceFixture = resolve(repoRoot, 'fixtures', 'acceptance');
  if (existsSync(acceptanceFixture)) {
    await mkdir(resolve(outDir, 'fixtures', 'acceptance'), { recursive: true });
    await cp(acceptanceFixture, resolve(outDir, 'fixtures', 'acceptance'), { recursive: true });
  }

  for (const launcher of ['EchoFlow.sh', 'EchoFlow.cmd', 'EchoFlow.vbs', 'README.md', 'LICENSE']) {
    const src = resolve(repoRoot, launcher);
    if (existsSync(src)) await copyFile(src, resolve(outDir, launcher));
  }
  if (platform !== 'win32' && existsSync(resolve(outDir, 'EchoFlow.sh'))) {
    await chmod(resolve(outDir, 'EchoFlow.sh'), 0o755);
  }

  const runtimePkg = createRuntimePackageManifest(pkg);
  await writeFile(resolve(outDir, 'package.json'), JSON.stringify(runtimePkg, null, 2) + '\n', 'utf8');
  if (existsSync(resolve(repoRoot, 'package-lock.json'))) {
    await copyFile(resolve(repoRoot, 'package-lock.json'), resolve(outDir, 'package-lock.json'));
  }

  if (embedNode) {
    if (!existsSync(nodeBin)) {
      throw new Error(`Binário Node informado não encontrado: ${nodeBin}`);
    }
    const runtimeDir = resolve(outDir, 'runtime');
    await mkdir(runtimeDir, { recursive: true });
    const destName = basename(nodeBin).toLowerCase().endsWith('.exe') ? 'node.exe' : 'node';
    const destPath = resolve(runtimeDir, destName);
    await copyFile(nodeBin, destPath);
    if (destName === 'node') await chmod(destPath, 0o755);
  }

  if (!skipNpmInstall) {
    const npmCmd = platform === 'win32' ? 'npm.cmd' : 'npm';
    const hasLock = existsSync(resolve(outDir, 'package-lock.json'));
    const args = hasLock ? ['ci', '--omit=dev', '--ignore-scripts'] : ['install', '--omit=dev', '--ignore-scripts'];
    execFileSync(npmCmd, args, {
      cwd: outDir,
      stdio: 'inherit',
      shell: platform === 'win32',
    });
  }

  return {
    outDir,
    version: runtimePkg.version,
    embeddedNode: embedNode,
    installedDeps: !skipNpmInstall,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({
    options: {
      'out-dir': { type: 'string' },
      'embed-node': { type: 'boolean', default: false },
      'node-bin': { type: 'string' },
      'skip-npm-install': { type: 'boolean', default: false },
    },
  });
  const result = await buildStandaloneBundle({
    ...(values['out-dir'] ? { outDir: resolve(values['out-dir']) } : {}),
    embedNode: Boolean(values['embed-node']),
    ...(values['node-bin'] ? { nodeBin: resolve(values['node-bin']) } : {}),
    skipNpmInstall: Boolean(values['skip-npm-install']),
  });
  console.log(JSON.stringify(result, null, 2));
}
