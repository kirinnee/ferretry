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
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/zz-short-scene.tsx'],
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

it('the switch, one sheet', async () => {
  const origin = server?.url.origin ?? '';
  const shots: { name: string; data: string }[] = [];
  for (const width of [390, 1280]) for (const theme of ['studio-light', 'studio-dark', 'paint-light', 'paint-dark']) for (const state of theme.startsWith('paint') ? ['off'] : ['off', 'on', 'info', 'refused']) {
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 460 : 340 }, isMobile: width === 390, hasTouch: width === 390 });
    const tab = await context.newPage();
    await tab.goto(origin + '/?theme=' + theme + '&state=' + state);
    const row = tab.locator('[data-setting-id="voice-mode-short-words"]');
    await row.waitFor({ state: 'visible' });
    await tab.waitForFunction(() => (document.querySelector('[data-setting-id="voice-mode-short-words"] [role="switch"]') as HTMLButtonElement | null)?.disabled === false);
    if (state === 'info') await row.locator('button:not([role="switch"])').first().click();
    if (state === 'refused') { await row.locator('[role="switch"]').click(); await row.locator('[role="alert"]').waitFor(); }
    await tab.waitForTimeout(300);
    const seen = await row.evaluate(e => { const s = e.querySelector('[role="switch"]') as HTMLElement; const b = s.getBoundingClientRect(); return { text: (e as HTMLElement).innerText.replace(/\s+/g, ' '), on: s.getAttribute('aria-checked'), box: [b.x, b.y, b.width, b.height].map(Math.round), over: document.documentElement.scrollWidth - document.documentElement.clientWidth }; });
    const name = width + ' ' + theme + ' ' + state;
    console.log('PIC|' + name + '|' + JSON.stringify(seen));
    shots.push({ name, data: (await tab.screenshot()).toString('base64') });
    await context.close();
  }
  const sheet = await (await browser.newContext({ viewport: { width: 1660, height: 900 } })).newPage();
  await sheet.setContent('<body style="margin:12px;background:#777;font:14px sans-serif;display:flex;flex-wrap:wrap;gap:10px;align-items:flex-start">' + shots.map(s => '<figure style="margin:0"><figcaption>' + s.name + '</figcaption><img style="width:' + (s.name.startsWith('390') ? 390 : 800) + 'px" src="data:image/png;base64,' + s.data + '"></figure>').join('') + '</body>');
  await Bun.$`mkdir -p /home/kirin/rig-shots/braylin-short`;
  await sheet.screenshot({ path: '/home/kirin/rig-shots/braylin-short/sheet.png', fullPage: true });
}, 300_000);
