import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser } from 'playwright-core';
import {
  cells,
  describeRoundMisses,
  roundSafeMisses,
  sceneBuilder,
  sharedChromium,
} from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_ACCOUNT_EXPORT_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-account-export-'));
  const child = Bun.spawn(
    [
      process.execPath,
      sceneBuilder,
      '--out',
      directory,
      '--entry',
      resolve(packageRoot, 'fixtures/account-export-scene.tsx'),
    ],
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
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 900, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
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

for (const viewport of VIEWPORTS_RUN)
  for (const scheme of valuesFor(viewport))
    describe(`account export: ${viewport.name} ${scheme}`, () => {
      it('confirms, reveals and hides within the screen at both sizes', async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          colorScheme: scheme,
          deviceScaleFactor: viewport.phone ? 2 : 1,
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
          reducedMotion: 'reduce',
        });
        try {
          const origin = server?.url.origin ?? '';
          await context.route('**/*', async route =>
            new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
          );
          const tab = await context.newPage();
          await tab.goto(`${origin}/?theme=studio-${scheme}&style=studio`);
          await tab.waitForSelector('[data-scene-ready]', { timeout: 15_000 });
          await tab.getByRole('button', { name: 'Export accounts…' }).click();
          await tab.getByRole('checkbox').nth(0).check();
          await tab.evaluate(async () => await document.fonts.ready);
          expect(await tab.getByRole('region', { name: 'Export summary' }).textContent()).toContain(
            '2FA seeds excluded. Recovery codes excluded.',
          );
          expect(
            await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
          ).toBeLessThanOrEqual(0);
          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${scheme}.png`), fullPage: true });
          const misses = await roundSafeMisses(tab);
          const [download] = await Promise.all([
            tab.waitForEvent('download'),
            tab.getByRole('button', { name: 'Confirm with passkey and download' }).click(),
          ]);
          expect(download.suggestedFilename()).toBe('accounts.csv');
          expect(await tab.getByRole('dialog').count()).toBe(0);
          expect(misses, `\n${describeRoundMisses(misses)}`).toEqual([]);
        } finally {
          await context.close();
        }
      });
    });
