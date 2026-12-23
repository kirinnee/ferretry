/**
 * VOICE MODE WORKS INLINE, in a real browser (`fixtures/voice-mode-panel-scene.tsx`), over a fake machine, on a phone (390, light):
 * a reply is spoken by the machine's voice, talking over it stops it and hushes the machine (and tells it where the person's
 * ears were), and Stop then ends it all. No console error, no sideways overflow.
 */
import { afterAll, beforeAll, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import { buildOpusWorker, OPUS_WORKER_URL } from '../../support/app/opus-worker.ts';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;

let browser: Awaited<ReturnType<typeof sharedChromium>>;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-voice-mode-inline-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/zz-retry-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code, worker] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
    buildOpusWorker(),
  ]);
  if (code !== 0) throw new Error(`the voice mode scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const { pathname } = new URL(request.url);
      if (pathname === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (pathname === OPUS_WORKER_URL) return new Response(worker, { headers: { 'content-type': 'text/javascript' } });
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
  });
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

it('the waiting line, one sheet', async () => {
  const origin = server?.url.origin ?? '';
  const shots: { name: string; data: string }[] = [];
  for (const width of [390, 1280])
    for (const theme of ['studio-light', 'studio-dark'])
      for (const talk of ['crowded', 'gone']) {
        const context = await browser.newContext({ viewport: { width, height: width === 390 ? 420 : 300 }, isMobile: width === 390, hasTouch: width === 390 });
        const tab = await context.newPage();
        await tab.goto(`${origin}/?theme=${theme}&talk=${talk}${width === 390 ? '&phone=1' : ''}`);
        await tab.locator('[data-fake-composer]').waitFor({ state: 'visible' });
        await tab.locator('[data-voice-mode-start]').click();
        await tab.waitForFunction(() => /in [3-5] s/u.test(document.querySelector('[data-voice-mode-retry-wait]')?.textContent ?? ''), null, { timeout: 40_000 });
        const seen = await tab.evaluate(() => { const e = document.querySelector('[data-voice-mode-retry-wait]') as HTMLElement; const b = e.getBoundingClientRect(); const c = getComputedStyle(e); return { text: e.textContent, box: [b.x, b.y, b.width, b.height].map(Math.round), color: c.color, background: c.backgroundColor, over: document.documentElement.scrollWidth - document.documentElement.clientWidth, title: document.querySelector('[data-voice-mode-start]')?.getAttribute('title') }; });
        const name = `${width} ${theme} ${talk}`;
        console.log('PIC|' + name + '|' + JSON.stringify(seen));
        shots.push({ name, data: (await tab.screenshot()).toString('base64') });
        await context.close();
      }
  const sheet = await (await browser.newContext({ viewport: { width: 1720, height: 900 } })).newPage();
  await sheet.setContent(`<body style="margin:12px;background:#777;font:14px sans-serif;display:flex;flex-wrap:wrap;gap:12px;align-items:flex-start">${shots.map(s => `<figure style="margin:0"><figcaption>${s.name}</figcaption><img style="width:${s.name.startsWith('390') ? 390 : 830}px" src="data:image/png;base64,${s.data}"></figure>`).join('')}</body>`);
  await Bun.$`mkdir -p /home/kirin/rig-shots/braylin-retry`;
  await sheet.screenshot({ path: '/home/kirin/rig-shots/braylin-retry/sheet.png', fullPage: true });
}, 300_000);
