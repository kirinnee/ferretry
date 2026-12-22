/**
 * "WHAT AGENTS MAY CONTROL" in a real browser (`fixtures/agent-control-scene.tsx`): five states, 390 and 1280 wide,
 * light and dark. Each is measured (no sideways scroll, 44 px targets on the phone, no console error) and its group is
 * written as a PNG into `$FY_SHOTS_DIR` (default `/tmp/fy-shots-agent-control`), named `f-agent-control-<state>-<width>-<mode>.png`.
 */
import { afterAll, beforeAll, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(120_000);
const packageRoot = import.meta.dir;
const OUT = process.env['FY_SHOTS_DIR'] ?? '/tmp/fy-shots-agent-control';

type Browser = Awaited<ReturnType<typeof sharedChromium>>;
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-agent-control-'));
  await mkdir(OUT, { recursive: true });
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/agent-control-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the scene did not build (${code}):\n${stderr}\n${stdout}`);
  const built = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const [css, js] = [await readFile(built.css, 'utf8'), await readFile(built.js, 'utf8')];
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (path === '/') return new Response(page, { headers: { 'content-type': 'text/html' } });
      return new Response('not here', { status: 404 });
    },
  });
  browser = await sharedChromium();
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const STATES = ['nothing', 'waits', 'held', 'replaced', 'problem'] as const;
const GROUP = '[data-setting-group="What agents may control"]';

for (const width of [390, 1280] as const)
  for (const mode of ['light', 'dark'] as const)
    it(`${width} ${mode}: every state fits, targets are big enough on a phone, and the group is photographed`, async () => {
      const origin = server?.url.origin ?? '';
      const context = await browser.newContext({
        viewport: { width, height: width === 390 ? 1400 : 1000 },
        colorScheme: mode,
        deviceScaleFactor: 1,
        isMobile: width === 390,
        hasTouch: width === 390,
      });
      await context.route('**/*', async route =>
        new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
      );
      try {
        for (const state of STATES) {
          const tab = await context.newPage();
          tab.setDefaultTimeout(10_000);
          const errors: string[] = [];
          tab.on('pageerror', error => errors.push(error.message));
          tab.on('console', message => {
            if (message.type() === 'error') errors.push(message.text());
          });
          await tab.goto(`${origin}/?theme=studio-${mode}&state=${state}`);
          await tab.waitForSelector(GROUP);
          await tab.waitForTimeout(400);
          if (state === 'held') {
            await tab.locator(`${GROUP} li:has-text("Page scripts") [role="switch"]`).click();
            await tab.locator('[data-change-submit]').click();
          }
          if (state === 'replaced') await tab.locator('[data-agent-control-keep-off="ferretrySettings"]').click();
          if (state === 'problem') {
            await tab.locator(`${GROUP} li:has-text("Terminals") [role="switch"]`).click();
            await tab.locator('[data-change-submit]').click();
          }
          await tab.waitForTimeout(500);
          const seen = await tab.evaluate(() => {
            const small = [...document.querySelectorAll<HTMLElement>('[data-setting-group="What agents may control"] button, [data-setting-group="What agents may control"] [role="switch"]')]
              .map(element => ({ name: (element.textContent || element.getAttribute('aria-labelledby') || '').trim().slice(0, 30), height: element.getBoundingClientRect().height, width: element.getBoundingClientRect().width }))
              .filter(box => box.height < 44 || box.width < 44);
            return {
              overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              small,
              notes: ['waiting', 'note', 'replaced', 'problem', 'not-saved'].filter(name => document.querySelector(`[data-agent-control-${name}]`) !== null),
            };
          });
          console.log(`SHOT ${state} ${width} ${mode} ${JSON.stringify(seen)}`);
          expect(seen.overflow, `no sideways scroll (${state})`).toBeLessThanOrEqual(0);
          if (width === 390) expect(seen.small, `every target 44 px or more (${state})`).toEqual([]);
          expect(errors, 'no console error').toEqual([]);
          await tab.locator(GROUP).screenshot({ path: join(OUT, `f-agent-control-${state}-${width}-${mode}.png`) });
          await tab.close();
        }
      } finally {
        await context.close();
      }
    });
