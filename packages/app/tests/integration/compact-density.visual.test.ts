/**
 * THE MACHINE HOME IS COMPACT, in a real browser, over a fake machine (`fixtures/calmer-machine-scene.tsx`).
 *
 * On a roomy look the cards read as too loose. A card on a machine's Home took the look's full panel air (28px on Exaggerated)
 * around two lines of text. The Home column (`daemon.status`) and the ferret side slot now take the composer's own padding,
 * `--gap-sm`, floored at half the corner radius so a round look stays round-safe (`styles/shell.css`, "COMPACT PANEL DENSITY").
 *
 * Pinned for the Connection card, at a phone, the unfolded foldable and a desktop, on the roomiest look (Exaggerated) and the
 * default (Studio): all four paddings are equal and are `max(--gap-sm, radius / 2)`; the roomy look is no longer 28px; the
 * header tap stays >= 40px; nothing scrolls sideways.
 *
 * Set `FY_DENSITY_SHOTS_DIR` to keep `<look>-<width>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_DENSITY_SHOTS_DIR ?? '';
const HOME = `/d/fy_daemon_${'a'.repeat(43)}`;

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-density-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/calmer-machine-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the scene did not build (${code}):\n${stderr}\n${stdout}`);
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
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const WIDTHS = [
  { width: 390, height: 844, phone: true },
  { width: 750, height: 900, phone: true },
  { width: 1_280, height: 800, phone: false },
] as const;
// Exaggerated is the roomiest look (28px panel air on a wide screen); Studio is the default.
const LOOKS = ['exaggerated', 'studio'] as const;

describe('a card on the machine Home is compact', () => {
  for (const look of LOOKS)
    for (const viewport of WIDTHS)
      it(`the Connection card takes the composer's padding (${look}, ${viewport.width})`, async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          colorScheme: 'light',
          deviceScaleFactor: viewport.phone ? 2 : 1,
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
        });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        try {
          await tab.goto(`${origin}${HOME}?theme=studio-light&state=ready`);
          await tab.waitForSelector('[data-active-carrier]', { timeout: 15_000 });
          await tab.evaluate(name => (document.documentElement.dataset.style = name), look);
          await tab.waitForTimeout(500);
          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `${look}-${viewport.width}.png`), fullPage: true });
          const read = await tab.evaluate(() => {
            const px = (value: string): number => Math.round(parseFloat(value) * 100) / 100;
            const card = document.querySelector('[data-active-carrier]') as HTMLElement;
            const style = getComputedStyle(card);
            // `--gap-sm` as the browser resolves it for the card, read through a probe.
            const probe = document.createElement('div');
            probe.style.cssText = 'padding-left: var(--gap-sm); position: absolute; visibility: hidden';
            card.append(probe);
            const gapSm = px(getComputedStyle(probe).paddingLeft);
            probe.remove();
            return {
              padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].map(px),
              gapSm,
              radius: px(style.borderTopLeftRadius),
              toggle: (
                document.querySelector('[data-connection-details-toggle]') as HTMLElement
              ).getBoundingClientRect().height,
              sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            };
          });
          const expected = Math.max(read.gapSm, read.radius / 2);
          expect(new Set(read.padding).size, 'all four paddings are equal').toBe(1);
          expect(read.padding[0]).toBeCloseTo(expected, 1);
          // The roomy look used to put 28px (wide) or 18px (phone) here.
          if (look === 'exaggerated') expect(read.padding[0]).toBeLessThanOrEqual(12);
          expect(read.toggle).toBeGreaterThanOrEqual(40);
          expect(read.sideways, 'no sideways scroll').toBeLessThanOrEqual(0);
        } finally {
          await context.close();
        }
      });
});
