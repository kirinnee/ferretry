/** SCRATCH (not for the PR): makes the +project pictures into $PICS_OUT. */
import { afterAll, beforeAll, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser } from 'playwright-core';

setDefaultTimeout(240_000);
const packageRoot = import.meta.dir;
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-pics-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/zz-pics-scene.tsx'],
    {
      cwd: packageRoot,
      stderr: 'pipe',
      stdout: 'pipe',
    },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>html, body, #root { height: 100%; margin: 0; }</style></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (path === '/') return new Response(html, { headers: { 'content-type': 'text/html' } });
      return new Response('not here', { status: 404 });
    },
  });
  browser = await sharedChromium();
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const OUT = process.env.PICS_OUT ?? '/tmp/pics';
const THEMES = [
  ['studio', 'light'],
  ['studio', 'dark'],
  ['paint', 'light'],
] as const;
const WIDTHS = [
  [390, 844, true],
  [1280, 900, false],
] as const;

it('takes the pictures', async () => {
  await mkdir(OUT, { recursive: true });
  const origin = server?.url.origin ?? '';
  for (const [width, height, touch] of WIDTHS)
    for (const [style, mode] of THEMES)
      for (const scene of ['menu', 'chat', 'page'] as const) {
        const context = await browser.newContext({
          viewport: { width, height },
          colorScheme: mode,
          deviceScaleFactor: 1,
          isMobile: touch,
          hasTouch: touch,
        });
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        const errors: string[] = [];
        tab.on('pageerror', error => errors.push(error.message));
        tab.setDefaultTimeout(10_000);
        try {
          await tab.goto(`${origin}/?scene=${scene}&style=${style}&mode=${mode}`);
          if (scene === 'menu') {
            await tab.waitForSelector('[data-composer-send]');
            await tab
              .locator('.fy-composer-input-layer textarea, .fy-composer-input-layer [contenteditable="true"]')
              .first()
              .click();
            await tab.keyboard.type('Look at +fer');
            await tab.waitForTimeout(800);
          } else if (scene === 'page') {
            await tab.waitForSelector('[data-project-handle]');
            await tab.waitForTimeout(600);
          } else {
            await tab.waitForTimeout(600);
            if (scene === 'chat') {
              const probe = await tab.evaluate(() => {
                const a = [...document.querySelectorAll('a')].find(x => x.textContent === '+old-site');
                if (!a) return 'no anchor';
                return JSON.stringify({
                  attr: a.hasAttribute('data-fy-reference-archived'),
                  after: getComputedStyle(a, '::after').content,
                  deco: getComputedStyle(a).textDecorationLine + ' ' + getComputedStyle(a).textDecorationStyle,
                  chain: (() => {
                    const c: string[] = [];
                    for (let e: Element | null = a; e && c.length < 8; e = e.parentElement)
                      c.push(e.tagName + '.' + String(e.className).slice(0, 30));
                    return c;
                  })(),
                });
              });
              console.log(`PROBE ${width} ${style} ${mode} ${probe}`);
            }
          }
          await tab.screenshot({
            path: join(OUT, `${width}-${style}-${mode}-${scene}.jpg`),
            type: 'jpeg',
            quality: 72,
          });
        } catch (error) {
          errors.push(`${scene}: ${(error as Error).message}`);
          await tab
            .screenshot({ path: join(OUT, `${width}-${style}-${mode}-${scene}-FAILED.jpg`), type: 'jpeg', quality: 60 })
            .catch(() => undefined);
        }
        if (errors.length > 0) console.log(`PICS ${width} ${style} ${mode} ${scene}: ${errors.join(' | ')}`);
        await context.close();
      }
  console.log(`PICS DONE in ${OUT}`);
});
