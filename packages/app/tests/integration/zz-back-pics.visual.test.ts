/** SCRATCH (not for merge): pictures of a page opened while the machine is away, and of the ferret list. Env: FY_BACK_SHOTS_DIR, FY_BACK_TAG. */
import { afterAll, beforeAll, describe, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, settled, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(300_000);
const packageRoot = import.meta.dir;
const out = process.env.FY_BACK_SHOTS_DIR ?? '/tmp/back-pics';
const tag = process.env.FY_BACK_TAG ?? 'now';
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-back-pics-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', resolve(packageRoot, 'fixtures/zz-back-scene.tsx')],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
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
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(html, { headers: { 'content-type': 'text/html' } }),
  });
  await mkdir(out, { recursive: true });
}, 300_000);
afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

describe('page opened while the machine is away', () => {
  for (const scheme of ['light', 'dark'] as const)
    for (const width of [390, 1280] as const)
      it(`${tag} ${scheme} ${width}`, async () => {
        const context = await browser.newContext({
          viewport: { width, height: width === 390 ? 844 : 800 },
          colorScheme: scheme,
          deviceScaleFactor: width === 390 ? 2 : 1,
          hasTouch: width === 390,
          isMobile: width === 390,
        });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const shot = (page: import('playwright-core').Page, name: string) =>
          page.screenshot({ path: join(out, `${tag}-${name}-${scheme}-${width}.png`) });
        const open = async (path: string) => {
          const page = await context.newPage();
          await page.goto(`${origin}${path}?look=default`);
          await page.waitForSelector('#root *', { timeout: 30_000 });
          await settled(page).catch(() => undefined);
          return page;
        };
        try {
          // 1. The ferret list, the machine away for longer than 3 s, nothing saved.
          const list = await open('/d/ws/ferrets');
          await list.waitForTimeout(4500);
          await shot(list, 'list-away');
          const edge = async (selector: string) => {
            const found = list.locator(selector).first();
            const box = (await found.count()) === 0 ? null : await found.boundingBox({ timeout: 2000 });
            return box === null ? null : Math.round(box.x * 10) / 10;
          };
          console.log(`MEASURE ${scheme} ${width} list-away sentence-left=${await edge('.fy-sbar__empty p')} find-left=${await edge('.fy-search')}`);
          await list.close();
          // 2. A page opened while away, nothing done in it, then the machine is back.
          const untouched = await open('/d/ws/settings/terminals/limits');
          await untouched.waitForTimeout(4500);
          await shot(untouched, 'page-away');
          await untouched.evaluate(() => (globalThis as { __FY_BACK__?: { come: () => void } }).__FY_BACK__?.come());
          await untouched.waitForTimeout(1500);
          await shot(untouched, 'page-back-untouched');
          await untouched.close();
          // 3. A page opened while away, something typed in it, then the machine is back: nothing is mounted over it; one line, one button.
          const touched = await open('/d/ws/settings/terminals/limits');
          await touched.waitForTimeout(4500);
          await touched.locator('.fy-settings-page').focus();
          await touched.keyboard.press('x');
          await touched.evaluate(() => (globalThis as { __FY_BACK__?: { come: () => void } }).__FY_BACK__?.come());
          await touched.waitForTimeout(1500);
          await shot(touched, 'page-back-touched');
          const button = touched.locator('[data-settings-read-again]');
          if ((await button.count()) > 0) {
            await button.click();
            await touched.waitForTimeout(1500);
            await shot(touched, 'page-back-read');
          }
          await touched.close();
        } finally {
          await context.close();
        }
      });
});
