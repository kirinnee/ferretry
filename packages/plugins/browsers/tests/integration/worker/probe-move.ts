import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { BrowserWorkerClient } from '../../../daemon/worker/client.ts';
import { REAL_WORKER } from '../../support/process-workers.ts';
import { wallClock } from '../../support/wall-clock.ts';
const PAGE = `<!doctype html><body style="margin:0"><div id="box" style="position:absolute;left:20px;top:300px;width:40px;height:40px;background:#000"></div><script>
window.go=false;let n=0;document.addEventListener("mousedown",e=>window.place(e.clientX-20));window.place=x=>{document.querySelector("#box").style.left=x+"px"};
const tick=()=>{if(window.go){n+=1;window.place(20+(n*7)%300)}requestAnimationFrame(tick)};requestAnimationFrame(tick);</script>`;
const root = await mkdtemp(join(tmpdir(), 'probe-move-'));
const site = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch: () => new Response(PAGE, { headers: { 'content-type': 'text/html' } }),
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
const earlier = new Set(context.pages());
const pageId = (await client.newPage({ url: `http://127.0.0.1:${String(site.port)}/` })).actedPageId;
const raw = context.pages().find(p => !earlier.has(p))!;
await raw.bringToFront();
const t0 = performance.now();
const log: string[] = [];
const listener = (f: { dataBase64: string; scale?: number }) =>
  log.push(`${Math.round(performance.now() - t0)}ms scale=${f.scale ?? 1} ${f.dataBase64.length}`);
await client.startScreencast(pageId, { width: 390, height: 700 }, listener);
await client.resize(pageId, { width: 390, height: 700, scale: 2 });
await Bun.sleep(1000);
log.push('--- outline change');
await raw.evaluate(() => {
  document.body.style.outline = '40px solid #c33';
});
await Bun.sleep(1200);
log.push('--- second outline change');
await raw.evaluate(() => {
  document.body.style.outline = '40px solid #33c';
});
await Bun.sleep(1200);
log.push('--- click');
const mouse = { kind: 'mouse', button: 'left', clickCount: 1, x: 200, y: 320 } as const;
await client.dispatchInput(pageId, { ...mouse, type: 'mousePressed', buttons: 1 });
await client.dispatchInput(pageId, { ...mouse, type: 'mouseReleased', buttons: 0 });
await Bun.sleep(1200);
console.log(log.join('\n'));
await client.stopScreencast(pageId, listener);
await client.close();
await context.close();
site.stop(true);
await rm(root, { recursive: true, force: true });
