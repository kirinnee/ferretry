/**
 * "LIVES IN" ON AN ACCOUNT'S PAGE IS ROUND-SAFE (G4 U8, docs/standards/theme). A real browser draws the REAL account page
 * (`fixtures/lives-in-scene.tsx`) from the answers of a real accounts daemon whose graph holds the links it noticed itself
 * (`support/daemon/graph-world.ts`; synthetic accounts only), at a phone (390) and a desktop (1440), light and dark, in the default
 * look (Studio), Studio with every radius at its highest, and Gen Z, and asserts the geometric rule of `round-safe.ts`.
 *
 *   lives      GitHub: "Lives in: work (via Google alice), seen …" and Forget this link
 *   forgotten  Forget pressed: the line is gone, the words say what stayed
 *
 * Set `FY_LIVES_IN_SHOTS_DIR` to keep `<look>-<viewport>-<scheme>-<state>.png` (they are not committed).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import {
  cells,
  describeRoundMisses,
  roundSafeMisses,
  sceneBuilder,
  settled,
  sharedChromium,
} from '@ferretry/app/testing/browser';
import type { AccountList, IdentityLinksView } from '../../../contract/routes/index.ts';
import { graphWorld, OTHER_PASSWORD, PASSWORD } from '../../support/daemon/graph-world.ts';

setDefaultTimeout(120_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_LIVES_IN_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  const world = await graphWorld();
  const fixture = JSON.stringify({
    list: (await world.h.request('GET', '/v1/accounts')).json<AccountList>(),
    links: (await world.h.request('GET', '/v1/accounts/identity-links')).json<IdentityLinksView>(),
  });
  await world.h.stop();
  expect(fixture).not.toContain(PASSWORD);
  expect(fixture).not.toContain(OTHER_PASSWORD);
  directory = await mkdtemp(join(tmpdir(), 'ferretry-lives-in-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/lives-in-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the lives-in scene did not build (${code}):\n${stderr}\n${stdout}`);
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
      if (path === '/fixture.json') return new Response(fixture, { headers: { 'content-type': 'application/json' } });
      return new Response(page, { headers: { 'content-type': 'text/html' } });
    },
  });
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

/** Every radius token at the roundest a style can ask for: the highest rounding, whatever the style. */
const HIGHEST_ROUNDING = [
  '--radius-xs',
  '--radius-sm',
  '--radius-md',
  '--radius-lg',
  '--radius-control',
  '--radius-panel',
  '--radius-badge',
  '--radius-tab',
  '--radius-input',
];
/** The roundest look first: the default run samples phone-light and desktop-dark (FY_VISUAL_GRID=full: every cell). */
const LOOKS = [
  { name: 'studio-highest', style: 'studio', palette: 'studio', highest: true },
  { name: 'genz', style: 'genz', palette: 'vaporwave', highest: false },
  { name: 'studio', style: 'studio', palette: 'studio', highest: false },
] as const;
const VIEWPORTS = [
  { name: '390', width: 390, height: 844, phone: true },
  { name: '1440', width: 1_440, height: 900, phone: false },
] as const;

const GRID = LOOKS.flatMap(look =>
  VIEWPORTS.flatMap(viewport =>
    (['light', 'dark'] as const).map(scheme => ({ look, viewport, scheme, width: viewport.width })),
  ),
);

for (const { look, viewport, scheme } of cells(GRID, { sample: ['look'] }))
  describe(`lives in on an account page: ${look.name} ${viewport.name} ${scheme}`, () => {
    for (const state of ['lives', 'forgotten'] as const)
      it.concurrent(state, async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          deviceScaleFactor: viewport.phone ? 2 : 1,
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
          colorScheme: scheme,
          reducedMotion: 'reduce',
        });
        try {
          const origin = server?.url.origin ?? '';
          await context.route('**/*', async route =>
            new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
          );
          const page = await context.newPage();
          await page.goto(`${origin}/?theme=${look.palette}-${scheme}&account=GITHUB`);
          await page.evaluate(
            ({ style, highest, tokens }) => {
              document.documentElement.setAttribute('data-style', style);
              if (highest)
                for (const token of tokens) document.documentElement.style.setProperty(token, 'var(--radius-round)');
            },
            { style: look.style, highest: look.highest, tokens: HIGHEST_ROUNDING },
          );
          await page.waitForSelector('[data-accounts-lives-in-link]');
          await page.evaluate(async () => await document.fonts.ready);
          const line = (await page.locator('[data-accounts-lives-in-line]').textContent()) ?? '';
          expect(line).toContain('Lives in: work (via Google alice), seen ');
          if (state === 'forgotten') {
            await page.click('[data-accounts-lives-in-forget]');
            await page.waitForSelector('[data-accounts-lives-in-outcome="forgotten"]');
            expect(await page.locator('[data-accounts-lives-in-link]').count()).toBe(0);
          }
          await settled(page);
          if (shotsDir !== '')
            await page.screenshot({
              path: join(shotsDir, `${look.name}-${viewport.name}-${scheme}-${state}.png`),
              fullPage: true,
            });
          const misses = await roundSafeMisses(page);
          expect(misses, `\n${describeRoundMisses(misses)}`).toEqual([]);
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          );
          expect(overflow, 'the page never scrolls sideways').toBeLessThanOrEqual(0);
        } finally {
          await context.close();
        }
      });
  });

/**
 * A FORGOTTEN link names its site in the row and on "Link again". Two sites whose long names differ only in the last word
 * (synthetic hosts, ...-east and ...-west) must both be readable at the narrowest phone (320): the row and its button wrap inside
 * the pane, so the pane is never wider than the screen and the distinguishing word is on screen.
 */
describe('lives in on an account page: forgotten links with long site names at 320', () => {
  it.concurrent('should wrap the row and the Link again button so both sites stay in the pane and readable', async () => {
    const context = await browser.newContext({
      viewport: { width: 320, height: 800 },
      deviceScaleFactor: 2,
      hasTouch: true,
      isMobile: true,
      colorScheme: 'light',
      reducedMotion: 'reduce',
    });
    try {
      const origin = server?.url.origin ?? '';
      await context.route('**/*', async route =>
        new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
      );
      const page = await context.newPage();
      await page.goto(`${origin}/?theme=studio-light&account=GITHUB&long=1`);
      await page.waitForSelector('[data-accounts-lives-in-forgotten]');
      await page.evaluate(async () => await document.fonts.ready);
      await settled(page);
      if (shotsDir !== '') await page.screenshot({ path: join(shotsDir, 'long-forgotten-320.png'), fullPage: true });
      const seen = await page.evaluate(() => {
        const width = document.documentElement.clientWidth;
        const pane = document.querySelector('[data-accounts-lives-in]');
        const rows = [...document.querySelectorAll('[data-accounts-lives-in-forgotten]')].map(row => {
          const line = row.querySelector('p');
          const button = row.querySelector('button');
          const box = (element: Element | null) => {
            const rect = element?.getBoundingClientRect();
            return { left: rect?.left ?? -1, right: rect?.right ?? -1 };
          };
          return {
            line: box(line),
            lineText: line?.textContent ?? '',
            button: box(button),
            buttonText: button?.textContent ?? '',
            buttonLabel: button?.getAttribute('aria-label') ?? '',
            buttonOverflow: button === null ? Infinity : button.scrollWidth - button.clientWidth,
          };
        });
        return {
          width,
          scroll: document.documentElement.scrollWidth,
          pane: pane?.getBoundingClientRect().right ?? -1,
          rows,
        };
      });
      expect(seen.rows).toHaveLength(2);
      expect(seen.scroll, 'the page never scrolls sideways').toBeLessThanOrEqual(seen.width);
      expect(seen.pane, 'the pane fits the screen').toBeLessThanOrEqual(seen.width);
      for (const [index, word] of ['east', 'west'].entries()) {
        const row = seen.rows[index];
        const site = `enterprise-authentication-internal-access-service-${word}.example.test`;
        expect(row?.lineText).toContain(site);
        expect(row?.buttonText).toBe(`Link again: ${site}`);
        expect(row?.buttonLabel).toBe(`Link again: ${site} to work`);
        expect(row?.line.right ?? Infinity, `${word}: the row is on screen`).toBeLessThanOrEqual(seen.width);
        expect(row?.button.right ?? Infinity, `${word}: the button is on screen`).toBeLessThanOrEqual(seen.width);
        expect(row?.buttonOverflow ?? Infinity, `${word}: the button label is not clipped`).toBeLessThanOrEqual(0);
      }
    } finally {
      await context.close();
    }
  });
});
