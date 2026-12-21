import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { BrowserWorkerClient } from '../../../daemon/worker/client.ts';
import { REAL_WORKER } from '../../support/process-workers.ts';
import { wallClock } from '../../support/wall-clock.ts';
const root = await mkdtemp(join(tmpdir(), 'probe-still-'));
const site = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch: () =>
    new Response(
      '<body style="margin:0"><h1>still</h1><div style="height:1px;background:#000;margin:50px 20px"></div>',
      { headers: { 'content-type': 'text/html' } },
    ),
});
const executablePath = Bun.which('google-chrome') ?? Bun.which('chromium');
const context = await chromium.launchPersistentContext(join(root, 'profile'), {
  executablePath,
  headless: true,
  viewport: null,
  args: ['--no-sandbox', '--no-proxy-server', '--remote-debugging-port=0'],
});
const cdp = Number((await Bun.file(join(root, 'profile', 'DevToolsActivePort')).text()).split('\n')[0]);
const client = await BrowserWorkerClient.connect({
  start: REAL_WORKER().start,
  clock: wallClock(),
  endpoint: `http://127.0.0.1:${String(cdp)}`,
  stageDirectory: join(root, 'stage'),
  environment: { HOME: process.env.HOME, PATH: process.env.PATH },
  frameIntervalMs: 0,
});
const pageId = (await client.newPage({ url: `http://127.0.0.1:${String(site.port)}/` })).actedPageId;
const t0 = performance.now();
const log: string[] = [];
const frames: string[] = [];
const listener = (f: { dataBase64: string; scale?: number }) => {
  frames.push(f.dataBase64);
  log.push(
    `${Math.round(performance.now() - t0)}ms scale=${f.scale ?? 1} bytes=${f.dataBase64.length} sha=${new Bun.CryptoHasher('sha1').update(f.dataBase64).digest('hex').slice(0, 8)}`,
  );
};
await client.startScreencast(pageId, { width: 390, height: 700 }, listener);
await Bun.sleep(1200);
log.push('--- resize to 2');
await client.resize(pageId, { width: 390, height: 700, scale: 2 });
await Bun.sleep(3000);
console.log(log.slice(0, 40).join('\n'));
console.log('total', log.length);
const decoder = await context.newPage();
const distinct = [...new Set(frames)];
const diffs = await decoder.evaluate(async (list: string[]) => {
  const px = async (b: string) => {
    const i = new Image();
    i.src = 'data:image/jpeg;base64,' + b;
    await i.decode();
    const c = document.createElement('canvas');
    c.width = i.width;
    c.height = i.height;
    const x = c.getContext('2d')!;
    x.drawImage(i, 0, 0);
    return x.getImageData(0, 0, i.width, i.height).data;
  };
  const base = await px(list[0]!);
  const out: number[] = [];
  for (const b of list) {
    const d = await px(b);
    let n = 0,
      max = 0;
    for (let k = 0; k < d.length; k += 4) {
      const e = Math.abs(d[k]! - base[k]!);
      if (e > 8) n += 1;
      if (e > max) max = e;
    }
    out.push(n * 1000 + max);
  }
  return out;
}, distinct);
console.log('distinct frames', distinct.length, 'diff pixels*1000+maxdiff vs first:', JSON.stringify(diffs));
await client.stopScreencast(pageId, listener);
await client.close();
await context.close();
site.stop(true);
await rm(root, { recursive: true, force: true });
