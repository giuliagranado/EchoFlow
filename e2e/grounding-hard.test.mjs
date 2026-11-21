import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CATEGORIES, generateHardDataset } from '../scripts/grounding/make-hard-dataset.mjs';
import { evalHard } from '../scripts/grounding/eval-hard.mjs';

const readLabels = async path => (await readFile(path, 'utf8')).trim().split('\n').map(l => JSON.parse(l));

test('grounding-hard e2e: deterministic, valid bboxes, mock gets 100% per category', { timeout: 180000 }, async () => {
  const workDir = await mkdtemp(join(tmpdir(), 'echoflow-grounding-hard-'));
  try {
    const a = await generateHardDataset({ perCategory: 2, outDir: join(workDir, 'a') });
    const b = await generateHardDataset({ perCategory: 2, outDir: join(workDir, 'b') });
    const labelsA = await readLabels(a.labelsPath);
    assert.equal(labelsA.length, CATEGORIES.length * 2);
    assert.equal(await readFile(a.labelsPath, 'utf8'), await readFile(b.labelsPath, 'utf8'), 'same seed must give identical labels');

    for (const item of labelsA) {
      assert.ok(CATEGORIES.includes(item.category));
      assert.ok(item.instruction.length > 5);
      assert.ok(item.bbox.width > 0 && item.bbox.height > 0);
      assert.ok(item.bbox.x >= 0 && item.bbox.y >= 0);
      assert.ok(item.bbox.x + item.bbox.width <= item.width);
      assert.ok(item.bbox.y + item.bbox.height <= item.height);
      assert.ok((await stat(join(a.outDir, item.image))).size > 1000);
    }

    const res = await evalHard({ provider: 'mock', labelsPath: a.labelsPath, outDir: join(workDir, 'out') });
    assert.equal(res.summary.accuracy, 1);
    assert.equal(res.summary.errors, 0);
    const summary = JSON.parse(await readFile(join(workDir, 'out', 'summary.json'), 'utf8'));
    assert.deepEqual(Object.keys(summary.byCategory).sort(), [...CATEGORIES].sort());
    for (const c of Object.values(summary.byCategory)) assert.deepEqual(c, { n: 2, hits: 2, accuracy: 1 });
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test('grounding-hard: shipped 60-item dataset is complete and mock-perfect', { timeout: 60000 }, async () => {
  const { resolve } = await import('node:path');
  const labelsPath = resolve(import.meta.dirname, '../datasets/grounding-hard/labels.jsonl');
  const labels = await readLabels(labelsPath);
  assert.equal(labels.length, 60);
  for (const c of CATEGORIES) assert.equal(labels.filter(l => l.category === c).length, 10);
  const res = await evalHard({ provider: 'mock', labelsPath, outDir: await mkdtemp(join(tmpdir(), 'echoflow-gh-out-')), perCategory: 0 });
  assert.equal(res.summary.accuracy, 1);
  await rm(res.outDir, { recursive: true, force: true });
});
