/**
 * THE FULL-PAGE "CANNOT USE THIS MACHINE" SCREENS, in a real browser, on a phone and a desktop, in light and dark, over fake
 * data (`fixtures/machine-stop-scene.tsx`): every end state is ONE page — a plain headline, a sentence of why, one main button,
 * quieter ways out — with none of the shell's chrome left behind. No daemon, no pairing code, no real path.
 *
 * Set `FY_MACHINE_STOP_SHOTS_DIR` to keep `<state>-<width>-<scheme>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PREVIEW_INSTALLER } from '@ferretry/std';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(30_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_MACHINE_STOP_SHOTS_DIR ?? '';
/** The style the shots are taken in (the pages must read in every look); the proof runs in the default, `studio`. */
const style = process.env.FY_MACHINE_STOP_STYLE ?? 'studio';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-machine-stop-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/machine-stop-scene.tsx'],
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
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
  });
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '1440', width: 1_440, height: 900, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
  { name: '1280', width: 1_280, height: 900, phone: false },
] as const;
/** Every width x scheme row; `cells` runs one phone-light and one desktop-dark of them (all four under FY_VISUAL_GRID=full). Every STATE keeps its case. */
const GRID = [{ viewport: VIEWPORTS[1], scheme: 'light' as const }];
/** The states that carry a command with its copy button are looked at in EVERY look: phone and desktop, light and dark. */
const EVERY_LOOK = [
  { viewport: VIEWPORTS[1], scheme: 'light' as const },
  { viewport: VIEWPORTS[1], scheme: 'dark' as const },
  { viewport: VIEWPORTS[2], scheme: 'light' as const },
  { viewport: VIEWPORTS[2], scheme: 'dark' as const },
];

const STATES = [
  {
    state: 'refused',
    kind: 'refused',
    headline: "This browser isn't connected to garden any more",
    main: 'Pair again',
  },
  {
    state: 'ferretry-4',
    kind: 'ferretry-4',
    headline: 'garden runs Ferretry 4',
    main: 'See how to install 5.0',
  },
  {
    // The machine reports the same version and no build stamp: it is the older one, and the page gives the nix line with the copy.
    state: 'needs-update-same',
    kind: 'needs-update',
    headline: 'Update garden to keep using it',
    main: 'Reload',
  },
  {
    state: 'app-not-here-yet',
    kind: 'needs-reload',
    headline: 'The new app is not here yet',
    main: 'Look now',
  },
] as const;

const open = async (
  viewport: (typeof VIEWPORTS)[number],
  scheme: 'light' | 'dark',
  state: string,
  kind: string = state,
) => {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    colorScheme: scheme,
    deviceScaleFactor: viewport.phone ? 2 : 1,
    hasTouch: viewport.phone,
    isMobile: viewport.phone,
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab: Page = await context.newPage();
  await tab.goto(`${origin}/d/ws?theme=studio-${scheme}&style=${style}&state=${state}`);
  await tab.waitForSelector(`[data-machine-stop="${kind}"]`, { timeout: 15_000 });
  await tab.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  return { tab, close: async () => await context.close() };
};

describe('every machine the browser cannot use at all is one full page', () => {
  for (const { viewport, scheme } of EVERY_LOOK)
    for (const { state, kind, headline, main } of STATES)
      if (state === 'needs-update-same' || GRID.some(look => look.viewport === viewport && look.scheme === scheme))
        it(`${state}: one page, no chrome, focus on the headline (${viewport.name}, ${scheme})`, async () => {
          const { tab, close } = await open(viewport, scheme, state, kind);
          try {
            // The words may follow an answer of the site, so the headline is waited for.
            await tab.getByRole('heading', { name: headline }).waitFor({ timeout: 15_000 });
            expect(await tab.locator('h1').allTextContents()).toEqual([headline]);
            // The shell's chrome is gone: no drawer, find box, nav icons or title bar.
            expect(
              await tab
                .locator('.fy-drawer, [data-slot="bottom"], [data-slot="phone-title"], [data-drawer-find], nav')
                .count(),
            ).toBe(0);
            expect(await tab.evaluate(() => document.activeElement?.tagName)).toBe('H1');
            // The state's own main button leads, and every stop carries the same ways on after it (F14225): another computer to pair, and
            // Remove, which is the last button on the page.
            const buttons = await tab.locator('button.kt-btn').allTextContents();
            expect(buttons[0]).toBe(main);
            expect(buttons.at(-1)).toBe('Remove this computer');
            expect(await tab.getByText('Pair another computer').count()).toBe(1);
            expect(await tab.getByText('Use another machine').count()).toBe(0);
            expect(await tab.getByText('Connection settings').count()).toBe(1);
            // No sideways scroll, and the headline and the main button are fully on screen.
            expect(
              await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
            ).toBeLessThanOrEqual(0);
            // The page with both lines is taller than a phone: it scrolls DOWN (the shot is the full page), so the main button is only held inside sideways there.
            for (const selector of ['h1', 'button.kt-btn']) {
              const box = await tab.locator(selector).first().boundingBox();
              expect(box, selector).not.toBeNull();
              expect(
                (box?.x ?? -1) >= 0 && (box?.x ?? 0) + (box?.width ?? 0) <= viewport.width,
                `${selector} inside`,
              ).toBe(true);
              if (state !== 'needs-update-same' || selector === 'h1')
                expect(
                  (box?.y ?? -1) >= 0 && (box?.y ?? 0) + (box?.height ?? 0) <= viewport.height,
                  `${selector} above the fold`,
                ).toBe(true);
            }
            if (state === 'needs-update-same') {
              // Two lines, each with its OWN copy button beside it, the whole line inside the card (it wraps, never scrolls the page).
              const installer = await tab.locator('[data-stop-way="installer"] [data-stop-command]').textContent();
              expect(installer).toBe(PREVIEW_INSTALLER);
              const line = await tab.locator('[data-stop-way="nix"] [data-stop-command]').textContent();
              expect(line).toMatch(
                /^bash <\(curl [^)]*\/kirinnee\/ferretry\/[0-9a-f]{40}\/scripts\/release\/nix-update\.sh\) update v5$/u,
              );
              expect(await tab.getByText('This keeps a copy of your data first.').count()).toBe(1);
              expect(
                await tab.locator('[data-stop-way="nix"]').getByText('This keeps a copy of your data first.').count(),
              ).toBe(1);
              expect(await tab.locator('[data-stop-way="installer"] [data-onboarding-copy]').count()).toBe(1);
              expect(await tab.locator('[data-stop-way="nix"] [data-onboarding-copy]').count()).toBe(1);
              expect(await tab.locator('[data-onboarding-copy]').count()).toBe(2);
              const card = await tab.locator('.fy-stop__card').boundingBox();
              for (const selector of ['[data-stop-command]', '[data-onboarding-copy]']) {
                for (const [index, element] of (await tab.locator(selector).all()).entries()) {
                  const box = await element.boundingBox();
                  expect(box, `${selector} ${index}`).not.toBeNull();
                  expect((box?.x ?? -1) >= (card?.x ?? 0), `${selector} ${index} inside the card (left)`).toBe(true);
                  expect(
                    (box?.x ?? 0) + (box?.width ?? 0) <= (card?.x ?? 0) + (card?.width ?? 0),
                    `${selector} ${index} inside the card (right)`,
                  ).toBe(true);
                }
              }
            }
            if (state === 'needs-update-same') {
              // The page scrolls inside the frame: the last line and the main button are reachable by scrolling, never cut off.
              await tab.locator('button.kt-btn').first().scrollIntoViewIfNeeded();
              const reached = await tab.locator('button.kt-btn').first().boundingBox();
              expect((reached?.y ?? -1) >= 0 && (reached?.y ?? 0) + (reached?.height ?? 0) <= viewport.height).toBe(
                true,
              );
              // The picture shows the WHOLE page: the window grows to the page's height first.
              const whole = await tab.evaluate(() =>
                Math.ceil(document.querySelector('.fy-stop')?.getBoundingClientRect().height ?? 0),
              );
              if (whole > viewport.height) await tab.setViewportSize({ width: viewport.width, height: whole + 8 });
            }
            if (shotsDir !== '')
              await tab.screenshot({
                path: join(shotsDir, `${state}-${viewport.name}-${scheme}${style === 'studio' ? '' : `-${style}`}.png`),
                fullPage: true,
              });
          } finally {
            await close();
          }
        });
});

describe('"Connection settings" always lands on This device, whichever machine is selected', () => {
  // The stopped machine is NOT the selected one: a second, healthy machine is paired and selected, so the recovery page
  // must not hand the click to that machine's Settings (`/d/lap/settings/device`).
  for (const { state, kind } of [{ state: 'no-key-other', kind: 'no-key' }] as const)
    it(`${kind} with another healthy machine selected: the click lands on /settings`, async () => {
      const { tab, close } = await open(VIEWPORTS[0], 'light', state, kind);
      try {
        // Keyboard activation of the real link: the click a person makes. (A box with no fonts installed has zero-width text, which a
        // pointer click refuses as "not visible"; the link's own click handler and the browser's navigation are the same.)
        await tab.getByText('Connection settings').focus();
        await tab.keyboard.press('Enter');
        await tab.waitForSelector('[data-machine-stop]', { state: 'detached', timeout: 15_000 });
        // Let any redirect the page would make settle before reading where it landed.
        await tab.evaluate(
          () => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
        );
        expect(new URL(tab.url()).pathname).toBe('/settings');
        expect(await tab.locator('h1').allTextContents()).toEqual(['This device']);
      } finally {
        await close();
      }
    });
});
