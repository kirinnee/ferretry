/**
 * THE SIGN-IN TREE IS ROUND-SAFE AND FITS A PHONE (W1-7, docs/standards/theme). A real browser draws Accounts' real "Signed-in
 * accounts" panel (`fixtures/sign-in-tree-scene.tsx`) over a scripted tree answer: a profile with every status and the
 * `elsewhere` tag, a nine-link chain with long hosts, and a profile with nothing. At a phone (390) and a desktop (1280), light
 * and dark, in Studio, Studio with every radius at its highest, and Gen Z, it asserts the geometric rule of `round-safe.ts`
 * and that nothing scrolls sideways.
 *
 * Set `FY_SIGN_IN_TREE_SHOTS_DIR` to keep `<look>-<viewport>-<scheme>.png` (they are not committed).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  cells,
  describeRoundMisses,
  roundSafeMisses,
  sceneBuilder,
  settled,
  sharedChromium,
} from '@ferretry/app/testing/browser';
import type { Browser } from 'playwright-core';

setDefaultTimeout(120_000);
const shotsDir = process.env.FY_SIGN_IN_TREE_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;
const origin = (): string => server?.url.origin ?? '';

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-sign-in-tree-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/sign-in-tree-scene.tsx'],
    { cwd: import.meta.dir, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the sign-in tree scene did not build (${code}):\n${stderr}\n${stdout}`);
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
const LOOKS = [
  { name: 'studio', style: 'studio', palette: 'studio', highest: false },
  { name: 'studio-highest', style: 'studio', palette: 'studio', highest: true },
  { name: 'genz', style: 'genz', palette: 'vaporwave', highest: false },
] as const;
const VIEWPORTS = [
  { name: '390', width: 390, height: 1400, phone: true },
  { name: '1280', width: 1_280, height: 1000, phone: false },
] as const;
/** The default run samples phone-light and desktop-dark; FY_VISUAL_GRID=full runs every width x scheme. */
const SAMPLED = cells(
  VIEWPORTS.flatMap(viewport =>
    (['light', 'dark'] as const).map(value => ({
      viewport,
      value,
      width: viewport.width,
      scheme: value === 'dark' ? 'dark' : 'light',
    })),
  ),
);
const VIEWPORTS_RUN = VIEWPORTS.filter(viewport => SAMPLED.some(cell => cell.viewport === viewport));
const valuesFor = (viewport: (typeof VIEWPORTS)[number]) =>
  SAMPLED.filter(cell => cell.viewport === viewport).map(cell => cell.value);

for (const look of LOOKS)
  for (const viewport of VIEWPORTS_RUN)
    for (const scheme of valuesFor(viewport))
      describe(`sign-in tree: ${look.name} ${viewport.name} ${scheme}`, () => {
        it.concurrent('draws the tree root first, with status and elsewhere, and fits', async () => {
          const context = await browser.newContext({
            viewport: { width: viewport.width, height: viewport.height },
            deviceScaleFactor: viewport.phone ? 2 : 1,
            hasTouch: viewport.phone,
            isMobile: viewport.phone,
            colorScheme: scheme,
            reducedMotion: 'reduce',
          });
          try {
            await context.route('**/*', async route =>
              new URL(route.request().url()).origin === origin() ? await route.continue() : await route.abort(),
            );
            const page = await context.newPage();
            await page.goto(`${origin()}/?theme=${look.palette}-${scheme}`);
            await page.evaluate(
              ({ style, highest, tokens }) => {
                document.documentElement.setAttribute('data-style', style);
                if (highest)
                  for (const token of tokens) document.documentElement.style.setProperty(token, 'var(--radius-round)');
              },
              { style: look.style, highest: look.highest, tokens: HIGHEST_ROUNDING },
            );
            await page.waitForSelector('[data-sign-in-tree="work"]');
            await page.evaluate(async () => await document.fonts.ready);
            const work = await page
              .locator('[data-sign-in-tree="work"] [data-sign-in-line]')
              .evaluateAll(nodes => nodes.map(node => node.textContent));
            expect(work).toEqual([
              'accounts.google.com · Google alice · work',
              'github.com · GitHub · work',
              'vercel.com · Vercel · work',
              'figma.com · Figma · work',
              'enterprise-authentication-internal-access-service.example.test · Enterprise single sign-on · work',
            ]);
            expect(await page.locator('[data-sign-in-tree="work"] [data-sign-in-elsewhere]').textContent()).toBe(
              'elsewhere: home',
            );
            expect(await page.locator('[data-sign-in-tree="deep"] [data-sign-in-node]').count()).toBe(9);
            expect(await page.locator('[data-identity-accounts="agent"]').textContent()).toContain('None noticed yet');
            await settled(page);
            if (shotsDir !== '')
              await page.screenshot({
                path: join(shotsDir, `${look.name}-${viewport.name}-${scheme}.png`),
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
