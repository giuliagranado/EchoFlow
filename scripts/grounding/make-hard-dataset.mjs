/*
 * Deterministic HARD grounding dataset (60 items = 6 categories x 10).
 * Same schema as make-dataset.mjs plus `category`; bbox = getBoundingClientRect at DPR 1.
 * Categories: icon-only, duplicate-context, small-targets, dark-low-contrast, dense, spatial.
 * Usage: node scripts/grounding/make-hard-dataset.mjs [--per-category 10] [--out datasets/grounding-hard] [--seed-base 1000]
 */
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const FIXTURE = resolve(ROOT, 'fixtures/grounding/hard.html');
const DEFAULT_OUT = resolve(ROOT, 'datasets/grounding-hard');

export const CATEGORIES = ['icon-only', 'duplicate-context', 'small-targets', 'dark-low-contrast', 'dense', 'spatial'];
const VIEWPORTS = [
  { width: 1280, height: 800 }, { width: 1366, height: 768 }, { width: 1440, height: 900 },
  { width: 1536, height: 864 }, { width: 1680, height: 1050 }, { width: 1920, height: 1080 },
];
const SMALL_VIEWPORT = { width: 1600, height: 1000 };

export async function generateHardDataset({ perCategory = 10, outDir = DEFAULT_OUT, seedBase = 1000 } = {}) {
  const resolvedOut = resolve(outDir);
  await mkdir(resolvedOut, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const items = [];
  let totalPngBytes = 0;
  try {
    for (const [ci, category] of CATEGORIES.entries()) {
      for (let k = 0; k < perCategory; k++) {
        const seed = seedBase + ci * 100 + k;
        const vp = category === 'small-targets' ? SMALL_VIEWPORT : VIEWPORTS[(k + ci) % VIEWPORTS.length];
        const context = await browser.newContext({ viewport: vp, deviceScaleFactor: 1 });
        const page = await context.newPage();
        try {
          await page.goto(`${pathToFileURL(FIXTURE).href}?cat=${category}&seed=${seed}&k=${k}`, { waitUntil: 'load' });
          await page.waitForFunction(() => window.__GROUNDING_META__ || window.__GROUNDING_ERROR__);
          const err = await page.evaluate(() => window.__GROUNDING_ERROR__);
          if (err) throw new Error(`${category} #${k} seed ${seed}: ${err}`);
          const meta = await page.evaluate(() => window.__GROUNDING_META__);
          const id = String(items.length + 1).padStart(2, '0');
          const image = `${id}.png`;
          const imagePath = resolve(resolvedOut, image);
          await page.screenshot({ path: imagePath, type: 'png' });
          totalPngBytes += (await stat(imagePath)).size;
          items.push({
            id, image, width: meta.width, height: meta.height, instruction: meta.instruction, bbox: meta.bbox,
            category, seed: meta.seed, layout: meta.layout, targetType: meta.targetType,
          });
        } finally {
          await context.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
  const labelsPath = resolve(resolvedOut, 'labels.jsonl');
  await writeFile(labelsPath, items.map(i => JSON.stringify(i)).join('\n') + '\n', 'utf8');
  return { count: items.length, outDir: resolvedOut, labelsPath, totalPngBytes, items };
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--per-category' && argv[i + 1]) opts.perCategory = Number.parseInt(argv[++i], 10);
    else if (argv[i] === '--out' && argv[i + 1]) opts.outDir = argv[++i];
    else if (argv[i] === '--seed-base' && argv[i + 1]) opts.seedBase = Number.parseInt(argv[++i], 10);
  }
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const r = await generateHardDataset(parseArgs(process.argv.slice(2)));
  console.log(JSON.stringify({
    count: r.count, outDir: r.outDir, labelsPath: r.labelsPath,
    totalPngMB: Number((r.totalPngBytes / (1024 * 1024)).toFixed(3)),
  }));
}
