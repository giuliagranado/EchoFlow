// Offline comparison on labeled screenshots. Ground truth is used only for scoring.
import { chromium } from 'playwright';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createProvider, isHit } from './providers.mjs';

const [, , labelsFile, providerName, model] = process.argv;
if (!labelsFile || !providerName || providerName === 'mock') {
  throw new Error('Usage: node scripts/grounding/compare-regions.mjs <labels.jsonl> <ollama|claude|agy> [model]');
}
const items = (await readFile(labelsFile, 'utf8')).trim().split(/\r?\n/).map(line => JSON.parse(line));
const provider = createProvider(providerName, { model });
const dir = await mkdtemp(join(tmpdir(), 'echo-regions-'));
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const item of items) {
    const path = resolve(dirname(labelsFile), item.image);
    const src = 'data:image/png;base64,' + (await readFile(path)).toString('base64');
    const input = { imagePath: path, width: item.width, height: item.height, instruction: item.instruction };
    const start = performance.now();
    const initial = await provider.locate(input);
    const initialMs = performance.now() - start;
    console.log(JSON.stringify({ id: item.id, variant: 'full', hit: isHit(initial, item.bbox), ms: initialMs }));
    for (const grid of [false, true]) {
      const refineStart = performance.now();
      const width = Math.min(320, item.width), height = Math.min(320, item.height);
      const x = Math.max(0, Math.min(item.width - width, Math.round(initial.x - width / 2)));
      const y = Math.max(0, Math.min(item.height - height, Math.round(initial.y - height / 2)));
      const encoded = await page.evaluate(async ({src,x,y,width,height,grid}) => {
        const img = new Image(); img.src = src; await img.decode();
        const canvas = document.createElement('canvas'); canvas.width = width*2; canvas.height = height*2;
        const ctx = canvas.getContext('2d'); ctx.drawImage(img,x,y,width,height,0,0,canvas.width,canvas.height);
        if(grid) {
          ctx.strokeStyle = 'rgba(0,150,255,0.65)';
          for(let i=1;i<4;i++) {
            ctx.beginPath(); ctx.moveTo(canvas.width*i/4,0); ctx.lineTo(canvas.width*i/4,canvas.height);
            ctx.moveTo(0,canvas.height*i/4); ctx.lineTo(canvas.width,canvas.height*i/4); ctx.stroke();
          }
        }
        return canvas.toDataURL().split(',')[1];
      }, {src,x,y,width,height,grid});
      const imagePath = join(dir,'region.png'); await writeFile(imagePath, Buffer.from(encoded,'base64'));
      const point = await provider.locate({ ...input, imagePath, width: width*2, height: height*2 });
      const hit = isHit({x:x+point.x/2,y:y+point.y/2},item.bbox);
      console.log(JSON.stringify({id:item.id,variant:grid?'crop-grid':'crop',hit,ms:initialMs+performance.now()-refineStart}));
    }
  }
} finally {
  await browser.close(); await rm(dir,{recursive:true,force:true});
}
