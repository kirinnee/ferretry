/**
 * SETTINGS › SIGN-INS in a real browser, drawn by the REAL mcp app half in the real Settings shell over fake answers
 * (`fixtures/sign-ins-register.ts`): at 1280 and 390, light and dark, with the rows it shows (needs sign-in, renew failed,
 * renewing, expiring, expired, self-renewing), a row whose words are far too long, and the empty list. Checks that nothing
 * scrolls sideways or is clipped, that every button keeps the 44 px touch floor on a phone, and that each row stands on the
 * shared design system (a `kt-btn`, a `kt-badge`) with no colour of its own.
 *
 * Set `FY_SIGN_INS_SHOTS_DIR` to keep `<viewport>-<theme>-<state>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { cells, sceneBuilder, settled, sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser } from 'playwright-core';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_SIGN_INS_SHOTS_DIR ?? '';
const SHELL_SCENE = resolve(packageRoot, '../../../../app/tests/integration/fixtures/settings-shell-scene.tsx');

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-sign-ins-'));
  // The entry is generated: the register module puts the fake answers on the shell scene, THEN the scene is imported (it reads the
  // registration once; a plain side-effect import would be dropped by `sideEffects: false`).
  const entry = join(directory, 'entry.tsx');
  await Bun.write(
    entry,
    `import { registerSignIns } from ${JSON.stringify(resolve(packageRoot, 'fixtures/sign-ins-register.ts'))};\nregisterSignIns();\nawait import(${JSON.stringify(SHELL_SCENE)});\n`,
  );
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', entry], {
    cwd: packageRoot,
    stderr: 'pipe',
    stdout: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the Sign-ins scene did not build (${code}):\n${stderr}\n${stdout}`);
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
}, 300_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VARIANTS = [
  { name: '1280-light', width: 1_280, height: 900, phone: false, theme: 'studio-light', scheme: 'light' },
  { name: '1280-dark', width: 1_280, height: 900, phone: false, theme: 'studio-dark', scheme: 'dark' },
  { name: '390-light', width: 390, height: 1_000, phone: true, theme: 'studio-light', scheme: 'light' },
  { name: '390-dark', width: 390, height: 1_000, phone: true, theme: 'studio-dark', scheme: 'dark' },
] as const;
const STATES = ['default', 'long', 'empty'] as const;

// Every state runs; the sample keeps phone-light and desktop-dark of the four variants (FY_VISUAL_GRID=full: all).
for (const variant of cells(VARIANTS))
  for (const state of STATES)
    describe(`Settings › Sign-ins at ${variant.name}, ${state}`, () => {
      it.concurrent('draws on the shared design system, fits the screen, and keeps its touch targets', async () => {
        const context = await browser.newContext({
          viewport: { width: variant.width, height: variant.height },
          deviceScaleFactor: variant.phone ? 2 : 1,
          hasTouch: variant.phone,
          isMobile: variant.phone,
          colorScheme: variant.scheme,
        });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const page = await context.newPage();
        const problems: string[] = [];
        page.on('pageerror', error => problems.push(error.message));
        try {
          await page.goto(`${origin}/d/ws/settings/mcp/sign-ins?theme=${variant.theme}&state=${state}`);
          await page.waitForSelector('[data-settings="sign-ins"]', { timeout: 20_000 });
          await page.waitForSelector(
            state === 'empty'
              ? '[data-sign-ins-list] , .fy-context-note, [data-settings="sign-ins"] p'
              : '[data-sign-in-row]',
          );
          await settled(page);
          if (shotsDir !== '') await page.screenshot({ path: join(shotsDir, `${variant.name}-${state}.png`) });
          const measured = await page.evaluate(() => {
            const root = document.querySelector<HTMLElement>('[data-settings="sign-ins"]');
            const box = (el: Element) => el.getBoundingClientRect();
            const buttons = [...document.querySelectorAll<HTMLElement>('[data-sign-in-refresh], [data-sign-in-start]')];
            const rows = [...document.querySelectorAll<HTMLElement>('[data-sign-in-row]')];
            const overflowing = rows.filter(row => row.scrollWidth > row.clientWidth + 1).length;
            return {
              page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              rootOverflow: root === null ? -1 : root.scrollWidth - root.clientWidth,
              rows: rows.length,
              overflowing,
              plainButtons: buttons.filter(button => !button.classList.contains('kt-btn')).length,
              badges: document.querySelectorAll('[data-sign-in-row] .kt-badge').length,
              smallTargets: buttons
                .filter(button => box(button).height < 44 - 0.5)
                .map(button => Math.round(box(button).height)),
              // Laptop width: the buttons sit on the badge's own line, even when Refresh is off with a reason.
              wrappedActions: rows.filter(row => {
                const badge = row.querySelector('[data-sign-in-status]');
                const actions = row.querySelector('[data-sign-in-actions]');
                return badge !== null && actions !== null && box(actions).top >= box(badge).bottom - 0.5;
              }).length,
              clippedBadges: [...document.querySelectorAll<HTMLElement>('[data-sign-in-row] .kt-badge')].filter(
                badge => box(badge).right > window.innerWidth + 0.5,
              ).length,
              ownColours: rows.flatMap(row =>
                [...row.querySelectorAll<HTMLElement>('[style]')].map(el => el.getAttribute('style') ?? ''),
              ),
            };
          });
          expect(problems).toEqual([]);
          expect(measured.page).toBeLessThanOrEqual(0);
          expect(measured.rootOverflow).toBeLessThanOrEqual(0);
          expect(measured.overflowing).toBe(0);
          expect(measured.plainButtons).toBe(0);
          expect(measured.clippedBadges).toBe(0);
          expect(measured.ownColours).toEqual([]);
          if (state === 'empty') expect(measured.rows).toBe(0);
          else expect(measured.badges).toBeGreaterThanOrEqual(measured.rows * 2);
          if (variant.phone) expect(measured.smallTargets).toEqual([]);
          else expect(measured.wrappedActions).toBe(0);
        } finally {
          await context.close();
        }
      });
    });
