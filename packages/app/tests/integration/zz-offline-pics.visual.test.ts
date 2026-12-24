/** SCRATCH (not for merge): pictures of Settings with the machine away. Env: FY_OFFLINE_SHOTS_DIR, FY_OFFLINE_TAG. */
import { afterAll, beforeAll, describe, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, settled, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(300_000);
const packageRoot = import.meta.dir;
const out = process.env.FY_OFFLINE_SHOTS_DIR ?? '/tmp/offline-pics';
const tag = process.env.FY_OFFLINE_TAG ?? 'now';
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-offline-pics-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', resolve(packageRoot, 'fixtures/zz-offline-scene.tsx')],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(page, { headers: { 'content-type': 'text/html' } }),
  });
  await mkdir(out, { recursive: true });
}, 300_000);
afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const PAGES = [{ name: 'voice-mode', path: '/d/ws/settings/voice/voice-mode', later: true }] as const;

describe('offline settings pictures', () => {
  for (const scheme of ['light', 'dark'] as const)
    for (const width of [390, 1280] as const)
      it(`${tag} ${scheme} ${width}`, async () => {
        const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 800 }, colorScheme: scheme, deviceScaleFactor: width === 390 ? 2 : 1, hasTouch: width === 390, isMobile: width === 390 });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route => (new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort()));
        try {
          for (const target of PAGES) {
            const page = await context.newPage();
            await page.goto(`${origin}${target.path}?look=default`);
            await page.waitForSelector('.fy-settings-page', { timeout: 30_000 });
            await settled(page).catch(() => undefined);
            await page.waitForTimeout(4500);
            await page.screenshot({ path: join(out, `${tag}-${target.name}-${scheme}-${width}.png`) });
            const box = await page.locator('[data-settings-look-again]').boundingBox();
            const card = await page.locator('[data-setting-group]').first().boundingBox();
            const line = await page.locator('[data-settings-offline]').boundingBox();
            console.log(`MEASURE ${scheme} ${width} button=${box?.height}x${box?.width} gapLineToCard=${card !== null && line !== null ? Math.round(card.y - (line.y + line.height)) : "?"}`);
            if (target.later) {
              // Look again now: "Looking…" at once, "still offline" after the 3 s every dial gets.
              await page.locator('[data-settings-look-again]').click();
              await page.waitForTimeout(300);
              await page.screenshot({ path: join(out, `${tag}-voice-mode-looking-${scheme}-${width}.png`) });
              await page.waitForTimeout(3500);
              await page.screenshot({ path: join(out, `${tag}-voice-mode-still-${scheme}-${width}.png`) });
            }
            await page.close();
          }
        } finally {
          await context.close();
        }
      });
});
