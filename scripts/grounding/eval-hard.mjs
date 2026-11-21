/*
 * Eval wrapper for the HARD grounding set: reuses eval.mjs and adds per-category accuracy.
 * Usage: node scripts/grounding/eval-hard.mjs --provider claude --model sonnet [--per-category 3] [--dataset path/labels.jsonl] [--out dir]
 * --per-category N keeps the first N items of each category (cheap smoke run); --limit N keeps the first N overall.
 */
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { evalDataset } from './eval.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DEFAULT_LABELS = resolve(ROOT, 'datasets/grounding-hard/labels.jsonl');

export async function evalHard({ labelsPath = DEFAULT_LABELS, perCategory, ...opts } = {}) {
  const labels = resolve(labelsPath);
  const items = (await readFile(labels, 'utf8')).split(/\r?\n/).filter(l => l.trim()).map(l => JSON.parse(l));
  const category = new Map(items.map(i => [i.id, i.category]));
  let effective = labels;
  if (perCategory > 0) {
    const seen = {};
    const kept = items.filter(i => (seen[i.category] = (seen[i.category] ?? 0) + 1) <= perCategory)
      .map(i => ({ ...i, image: resolve(dirname(labels), i.image) }));
    effective = join(await mkdtemp(join(tmpdir(), 'grounding-hard-')), 'labels.jsonl');
    await writeFile(effective, kept.map(i => JSON.stringify(i)).join('\n') + '\n', 'utf8');
  }
  const res = await evalDataset({ ...opts, labelsPath: effective });
  const byCategory = {};
  for (const r of res.results) {
    const c = (byCategory[category.get(r.id) ?? 'unknown'] ??= { n: 0, hits: 0, accuracy: 0 });
    c.n += 1;
    if (r.hit) c.hits += 1;
  }
  for (const c of Object.values(byCategory)) c.accuracy = Number((c.hits / c.n).toFixed(4));
  Object.assign(res.summary, { dataset: labels, byCategory });
  await writeFile(resolve(res.outDir, 'summary.json'), JSON.stringify(res.summary, null, 2) + '\n', 'utf8');
  return res;
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = argv[i + 1];
    if (a === '--provider' && v) opts.provider = argv[++i];
    else if (a === '--model' && v) opts.model = argv[++i];
    else if (a === '--limit' && v) opts.limit = Number.parseInt(argv[++i], 10);
    else if (a === '--per-category' && v) opts.perCategory = Number.parseInt(argv[++i], 10);
    else if (a === '--dataset' && v) opts.labelsPath = argv[++i];
    else if (a === '--out' && v) opts.outDir = argv[++i];
  }
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { outDir, summary } = await evalHard(parseArgs(process.argv.slice(2)));
  console.log(JSON.stringify({ outDir, summary }));
}
