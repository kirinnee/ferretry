/** The existing sceneBuilder/sharedChromium harness checks the overview at 390/1280 and two viewer timezones. */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);
let browser: Awaited<ReturnType<typeof sharedChromium>>;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-warden-offline-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/warden-offline-scene.tsx'],
    { cwd: import.meta.dir, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`The offline overview scene did not build (${code}): ${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html,body,#root{height:auto!important;min-height:0!important;overflow:visible!important;margin:0}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(html, { headers: { 'content-type': 'text/html' } }),
  });
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

describe('the machine’s one offline line', () => {
  for (const width of [390, 1280]) {
    for (const timezoneId of ['America/Los_Angeles', 'Asia/Tokyo']) {
      it(`fits the overview and uses the viewer’s local time (${width}, ${timezoneId})`, async () => {
        const context = await browser.newContext({ viewport: { width, height: 900 }, timezoneId, locale: 'en-GB' });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        try {
          await tab.goto(origin);
          const time = timezoneId === 'America/Los_Angeles' ? '10:42' : '03:42';
          const text = `Offline since ${time} — holding nudges, stops, moves and asks`;
          const line = tab.getByText(text, { exact: true });
          await line.waitFor({ state: 'visible' });
          expect(await line.count()).toBe(1);
          expect(await tab.locator('header').innerText()).toContain(text);
          expect(await tab.locator('[data-warden-row]').count()).toBe(2);
          const fit = await line.evaluate(element => {
            const box = element.getBoundingClientRect();
            return { left: box.left, right: box.right, overflow: document.documentElement.scrollWidth > innerWidth };
          });
          expect(fit.left).toBeGreaterThanOrEqual(0);
          expect(fit.right).toBeLessThanOrEqual(width);
          expect(fit.overflow).toBe(false);
        } finally {
          await context.close();
        }
      });
    }
  }
});
