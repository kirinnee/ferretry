/* Measurement only (never a test): what each device scale costs at 390x700, on a text page and a moving page.
   Run on a server: bun tests/integration/worker/device-scale-measure.ts */
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { BrowserWorkerClient } from '../../../daemon/worker/client.ts';
import { REAL_WORKER } from '../../support/process-workers.ts';
import { wallClock } from '../../support/wall-clock.ts';

const VIEW = { width: 390, height: 700 };
const WINDOW_MS = 8_000;
const RELAY_RECORD = 48 * 1024;

const lorem = Array.from(
  { length: 400 },
  (_, i) =>
    `<p>Paragraph ${i}: the quick brown fox jumps over the lazy dog, again and again, with commas, numbers 0123456789 and a little more text to fill the line.</p>`,
).join('');
const PAGES: Record<string, string> = {
  'text-still': `<body style="margin:0;font:15px/1.4 sans-serif;color:#111;background:#fff">${lorem}`,
  'text-scrolling': `<body style="margin:0;font:15px/1.4 sans-serif;color:#111;background:#fff">${lorem}<script>let y=0;setInterval(()=>{if(!window.stopped){y+=3;scrollTo(0,y%20000)}},16)</script>`,
  moving: `<body style="margin:0;background:#123"><canvas id=c width=390 height=700 style="width:390px;height:700px"></canvas><script>const c=document.getElementById('c').getContext('2d');let t=0;(function f(){if(window.stopped)return requestAnimationFrame(f);t+=1;c.fillStyle='#123';c.fillRect(0,0,390,700);for(let i=0;i<40;i++){c.fillStyle='hsl('+((i*9+t*3)%360)+',80%,60%)';c.beginPath();c.arc(195+Math.cos(t/20+i)*150,350+Math.sin(t/17+i*1.3)*280,18,0,7);c.fill()}c.fillStyle='#fff';c.font='16px sans-serif';c.fillText('frame '+t,10,20);requestAnimationFrame(f)})()</script>`,
};

async function jiffies(root: number): Promise<number> {
  const all = new Map<number, number>();
  for (const name of await readdir('/proc')) {
    if (!/^\d+$/u.test(name)) continue;
    try {
      const stat = (await readFile(`/proc/${name}/stat`, 'utf8')).replace(/^.*\) /u, '').split(' ');
      all.set(Number(name), Number(stat[1]));
      all.set(-Number(name), Number(stat[11]) + Number(stat[12]));
    } catch {
      /* gone */
    }
  }
  const mine = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [pid, parent] of all)
      if (pid > 0 && mine.has(parent) && !mine.has(pid)) {
        mine.add(pid);
        grew = true;
      }
  }
  let sum = 0;
  for (const pid of mine) sum += all.get(-pid) ?? 0;
  return sum;
}

const root = await mkdtemp(join(tmpdir(), 'scale-measure-'));
const site = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch: req =>
    new Response(PAGES[new URL(req.url).pathname.slice(1)] ?? '', { headers: { 'content-type': 'text/html' } }),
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
const hz = 100;
for (const [name] of Object.entries(PAGES)) {
  for (const scale of [1, 2, 3]) {
    const pageId = (await client.newPage({ url: `http://127.0.0.1:${String(site.port)}/${name}` })).actedPageId;
    await context
      .pages()
      .find(p => p.url().endsWith(`/${name}`))
      ?.bringToFront();
    const sizes: number[] = [];
    const soft: number[] = [];
    const sharp: number[] = [];
    let sharpAt = 0;
    const listener = (f: { dataBase64: string; scale?: number }) => {
      const bytes = Math.floor((f.dataBase64.length * 3) / 4);
      sizes.push(bytes);
      if ((f.scale ?? 1) > 1) {
        sharp.push(bytes);
        if (sharpAt === 0) sharpAt = performance.now();
      } else soft.push(bytes);
    };
    await client.startScreencast(pageId, { ...VIEW, ...(scale > 1 ? { scale } : {}) }, listener);
    if (scale > 1) await client.resize(pageId, { ...VIEW, scale });
    await Bun.sleep(1500);
    const firstKB = +((sizes[0] ?? 0) / 1024).toFixed(1);
    sizes.length = 0;
    const cpu0 = await jiffies(process.pid);
    const t0 = Date.now();
    await Bun.sleep(WINDOW_MS);
    const secs = (Date.now() - t0) / 1000;
    const cpu1 = await jiffies(process.pid);
    const n = sizes.length;
    const nSoft = soft.length;
    const nSharp = sharp.length;
    // Stop the page, and time the sharp picture from the last change; then watch the still page for 3 s.
    const raw = context.pages().find(p => p.url().endsWith(`/${name}`));
    sharpAt = 0;
    const stoppedAt = performance.now();
    await raw?.evaluate(() => {
      (window as unknown as { stopped: boolean }).stopped = true;
    });
    const stillCpu0 = await jiffies(process.pid);
    await Bun.sleep(3_000);
    const stillCpu1 = await jiffies(process.pid);
    const toSharpMs = sharpAt === 0 ? null : Math.round(sharpAt - stoppedAt);
    const sharpKB =
      sharp.length === 0
        ? 0
        : sharp.slice(nSharp).reduce((a, b) => a + b, 0) / Math.max(1, sharp.length - nSharp) / 1024;
    const avg = n === 0 ? 0 : sizes.reduce((a, b) => a + b, 0) / n;
    console.log(
      JSON.stringify({
        page: name,
        scale,
        frames: n,
        fps: +(n / secs).toFixed(1),
        avgKB: +(avg / 1024).toFixed(1),
        maxKB: +(Math.max(0, ...sizes) / 1024).toFixed(1),
        relayRecordsPerFrame: +(avg / RELAY_RECORD).toFixed(2),
        kBps: +(sizes.reduce((a, b) => a + b, 0) / 1024 / secs).toFixed(0),
        cpuCores: +((cpu1 - cpu0) / hz / secs).toFixed(2),
        softFps: +(nSoft / secs).toFixed(1),
        sharpFramesWhileMoving: nSharp,
        toSharpMs,
        sharpKB: +sharpKB.toFixed(1),
        stillCpuCores: +((stillCpu1 - stillCpu0) / hz / 3).toFixed(2),
      }),
    );
    // One change on the still page: how long until the first frame, and until the sharp one.
    const before = soft.length + sharp.length;
    sharpAt = 0;
    const firstSeen: { at: number } = { at: 0 };
    const poll = setInterval(() => {
      if (firstSeen.at === 0 && soft.length + sharp.length > before) firstSeen.at = performance.now();
    }, 1);
    const changedAt = performance.now();
    await raw?.evaluate(() => {
      const mark = document.createElement('div');
      mark.style.cssText = 'position:fixed;left:0;top:0;width:120px;height:120px;background:#c33;z-index:9';
      document.body.append(mark);
    });
    await Bun.sleep(1_200);
    clearInterval(poll);
    console.log(
      JSON.stringify({
        page: name,
        scale,
        oneChange: {
          firstFrameMs: firstSeen.at === 0 ? null : Math.round(firstSeen.at - changedAt),
          sharpMs: sharpAt === 0 ? null : Math.round(sharpAt - changedAt),
        },
      }),
    );
    await client.stopScreencast(pageId, listener);
    await client.closePage(pageId);
  }
}
await client.close();
await context.close();
site.stop(true);
await rm(root, { recursive: true, force: true });
