/**
 * THE FERRET LIST OVER DEVICE SYNC, in a real browser over fixed fake data (`fixtures/list-sync-scene.tsx`): the real list
 * drawn from a copy, live, offline, empty, locked and with older stopped ferrets left out, at phone and desktop width, light
 * and dark. No daemon.
 *
 * Set `FY_LIST_SYNC_SHOTS_DIR` to keep `<viewport>-<theme>-<state>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cells, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(30_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_LIST_SYNC_SHOTS_DIR ?? '';

type Browser = Awaited<ReturnType<typeof sharedChromium>>;

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-list-sync-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/list-sync-scene.tsx'],
    {
      cwd: packageRoot,
      stderr: 'pipe',
      stdout: 'pipe',
    },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the list-sync scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/app.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } });
      if (path === '/') return new Response(html, { headers: { 'content-type': 'text/html' } });
      return new Response('not here', { status: 404 });
    },
  });
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VARIANTS_GRID = [
  { name: '1280-light', width: 1_280, height: 800, phone: false, scheme: 'light' },
  { name: '1280-dark', width: 1_280, height: 800, phone: false, scheme: 'dark' },
  { name: '390-light', width: 390, height: 844, phone: true, scheme: 'light' },
  { name: '390-dark', width: 390, height: 844, phone: true, scheme: 'dark' },
] as const;
// The default run samples phone-light and desktop-dark; `FY_VISUAL_GRID=full` runs every cell. Every state still runs.
const VARIANTS = cells(VARIANTS_GRID);

/** What each state must show on screen, in the words a person reads. */
const STATES = [
  { state: 'copy', rows: 4, says: ['As of'], not: ['Can’t reach', 'Locked.'] },
  { state: 'live', rows: 4, says: [], not: ['As of', 'Can’t reach', 'Locked.'] },
  { state: 'offline', rows: 4, says: ['As of', 'Can’t reach this machine. Retrying.'], not: ['Locked.'] },
  { state: 'empty', rows: 0, says: [], not: ['As of', 'Can’t reach', 'Locked.'] },
  {
    state: 'locked',
    rows: 4,
    says: ['As of', 'Locked. Unlock to update.', 'Unlock'],
    not: ['Can’t reach', 'Try again'],
  },
  {
    state: 'locked-empty',
    rows: 0,
    says: ['Locked. Unlock to update.', 'Unlock'],
    not: ['As of', 'Reading ferrets', 'Try again'],
  },
  {
    state: 'partial',
    rows: 4,
    says: ['As of', 'Can’t reach this machine', 'Older or other ferrets may be missing.'],
    not: ['Locked.'],
  },
  { state: 'more', rows: 5, says: ['Older stopped ferrets are not shown.', 'Show all'], not: ['Locked.'] },
] as const;

describe('the ferret list over Device Sync', () => {
  for (const variant of VARIANTS) {
    for (const scene of STATES) {
      it.concurrent(`${variant.name}: ${scene.state}`, async () => {
        const context = await browser.newContext({
          viewport: { width: variant.width, height: variant.height },
          deviceScaleFactor: variant.phone ? 2 : 1,
          hasTouch: variant.phone,
          isMobile: variant.phone,
          colorScheme: variant.scheme,
        });
        const tab = await context.newPage();
        tab.setDefaultTimeout(8_000);
        const problems: string[] = [];
        tab.on('pageerror', error => problems.push(error.message));
        try {
          await tab.goto(`${server?.url.origin ?? ''}/?theme=studio-${variant.scheme}&state=${scene.state}`);
          await tab.waitForSelector('.fy-sbar__list, [data-sbar-unlock]', { timeout: 8_000 });
          const text = await tab.locator('body').innerText();
          expect(await tab.locator('[data-sbar-session]').count()).toBe(scene.rows);
          for (const phrase of scene.says) expect(text).toContain(phrase);
          for (const phrase of scene.not) expect(text).not.toContain(phrase);
          expect(await tab.locator('[role="progressbar"]').count()).toBe(0);
          const overflow = await tab.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
          expect(overflow).toBeLessThanOrEqual(0);
          expect(problems).toEqual([]);
          if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${variant.name}-${scene.state}.png`) });
        } finally {
          await context.close();
        }
      });
    }
  }
});
