/**
 * The Restart buttons in a real browser, light and dark, 1280 and 390: the Info "Settings" notice (Running with older settings —
 * Restart to apply), the Info "About this ferret" Restart and the paused-restart panel's "Restart anyway".
 *
 * Each is the shared `Button`, nothing else: a routine restart is `secondary` (the bare `.kt-btn`, no `data-variant`, no custom
 * class, no one-off colour), the one that stops running work and says so is `destructive`, and every label reads at WCAG AA (4.5:1)
 * against the fill behind it.
 *
 * Fake data, no network (`fixtures/restart-buttons-scene.tsx`). Set `FY_RESTART_BUTTONS_SHOTS_DIR` to keep PNGs.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cells, COLOUR_TOOLS, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_RESTART_BUTTONS_SHOTS_DIR ?? '';

type Browser = Awaited<ReturnType<typeof sharedChromium>>;

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-restart-buttons-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/restart-buttons-scene.tsx'],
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
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(html, { headers: { 'content-type': 'text/html' } }),
  });
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VARIANTS_GRID = [
  { name: '1280-light', width: 1_280, height: 900, phone: false, scheme: 'light' },
  { name: '1280-dark', width: 1_280, height: 900, phone: false, scheme: 'dark' },
  { name: '390-light', width: 390, height: 844, phone: true, scheme: 'light' },
  { name: '390-dark', width: 390, height: 844, phone: true, scheme: 'dark' },
] as const;
// The default run samples phone-light and desktop-dark; `FY_VISUAL_GRID=full` runs every cell. Every state still runs.
const VARIANTS = cells(VARIANTS_GRID);

/** The Restart buttons, each by where it sits: what it is, and the variant the design system gives it. */
const BUTTONS = [
  { name: 'settings-notice', selector: '[data-case="settings-notice"] [data-info-restart]', variant: null },
  { name: 'about', selector: '[data-case="about"] [data-info-restart]', variant: null },
  { name: 'restart-anyway', selector: '[data-restart-refusal-anyway]', variant: 'destructive' },
] as const;

for (const variant of VARIANTS)
  describe(`Restart buttons ${variant.name}`, () => {
    const withScene = async (run: (tab: Awaited<ReturnType<Browser['newPage']>>) => Promise<void>): Promise<void> => {
      const context = await browser.newContext({
        viewport: { width: variant.width, height: variant.height },
        colorScheme: variant.scheme,
        deviceScaleFactor: variant.phone ? 2 : 1,
        hasTouch: variant.phone,
        isMobile: variant.phone,
      });
      const tab = await context.newPage();
      tab.setDefaultTimeout(10_000);
      try {
        await tab.goto(`${server?.url.origin ?? ''}/?style=studio&palette=studio&mode=${variant.scheme}`);
        await tab.waitForSelector('[data-restart-refusal-anyway]');
        await tab.evaluate(async () => await document.fonts.ready);
        await tab.evaluate(COLOUR_TOOLS);
        await run(tab);
      } finally {
        await context.close();
      }
    };

    for (const button of BUTTONS)
      it.concurrent(`${button.name}: is the shared Button (${button.variant ?? 'secondary'}), no custom class, label at AA`, () =>
        withScene(async tab => {
          const found = await tab.evaluate(selector => {
            const element = document.querySelector<HTMLElement>(selector);
            if (element === null) return null;
            const { backdrop, over, ratio, rgba } = (
              window as unknown as {
                __colour: {
                  backdrop: (e: HTMLElement) => [number, number, number];
                  over: (t: readonly number[], b: readonly number[]) => [number, number, number];
                  ratio: (a: readonly number[], b: readonly number[]) => number;
                  rgba: (c: string) => [number, number, number, number];
                };
              }
            ).__colour;
            const bg = backdrop(element);
            const ink = rgba(getComputedStyle(element).color);
            return {
              classes: element.className,
              variant: element.getAttribute('data-variant'),
              ratio: ratio(over(ink, [...bg, 1]), bg),
              border: getComputedStyle(element).borderTopColor,
            };
          }, button.selector);
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${variant.name}.png`), fullPage: true });
          expect(found, `${button.name} is drawn`).not.toBeNull();
          expect(found?.classes.split(/\s+/)).toContain('kt-btn');
          expect(found?.classes.split(/\s+/).filter(name => name !== 'kt-btn' && !name.startsWith('kt-btn--'))).toEqual(
            [],
          );
          expect(found?.variant).toBe(button.variant);
          expect(found?.ratio ?? 0).toBeGreaterThanOrEqual(4.5);
          expect(found?.border).not.toBe('rgba(0, 0, 0, 0)');
        }));
  });
