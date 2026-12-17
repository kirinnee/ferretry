/**
 * THE WORK LANES, in a real browser (Work wiring E15): the nine fixed lanes in board order, a task face with its kind,
 * stage and badges, and one lane at a time under a count strip on a phone. Set `FY_G5_SHOTS_DIR` to keep
 * `work-lanes-<width>-<mode>.png`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_G5_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-work-lanes-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/work-lanes-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the Work lanes scene did not build (${code}):\n${stderr}\n${stdout}`);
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
      if (path === '/') return new Response(page, { headers: { 'content-type': 'text/html' } });
      return new Response('not here', { status: 404 });
    },
  });
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const LANES = ['New', 'Discovery', 'Spec', 'Ready', 'Doing', 'Built', 'Proving', 'Done', 'Parked'];
const SIZES = [
  { name: '390', width: 390, height: 844, scale: 2 },
  { name: '1440', width: 1_440, height: 900, scale: 1 },
] as const;

describe('the Work lanes', () => {
  for (const { name, width, height, scale } of SIZES)
    for (const mode of ['light', 'dark'] as const)
      it(`draws the nine lanes with kind, stage and badges (${name}, ${mode})`, async () => {
        const context = await browser.newContext({
          viewport: { width, height },
          colorScheme: mode,
          deviceScaleFactor: scale,
        });
        try {
          const origin = server?.url.origin ?? '';
          await context.route('**/*', async route =>
            new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
          );
          const tab = await context.newPage();
          // Closed work is shown, so all nine lanes are on the page.
          await tab.goto(`${origin}/?style=studio&mode=${mode}&search=state%3Dall`);
          await tab.waitForSelector('[data-task]', { timeout: 10_000 });
          expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

          if (width === 390) {
            // One lane at a time under a strip of the nine, each with its count.
            const chips = await tab.locator('.fy-board-phone__chip .fy-board-phone__chip-name').allTextContents();
            expect(chips).toEqual(LANES);
            for (const lane of ['doing', 'ready', 'parked']) {
              await tab.locator(`.fy-board-phone__chip[data-lane="${lane}"]`).click();
              await tab.waitForSelector(`.fy-board-phone__panel[data-lane="${lane}"] [data-task]`, { timeout: 5_000 });
              if (shotsDir !== '')
                await tab.screenshot({ path: join(shotsDir, `work-lanes-${name}-${mode}-${lane}.png`) });
            }
            // Parked holds the Work task AND the snoozed legacy task, which is stored under Doing's old lane.
            const parkedPanel = tab.locator('.fy-board-phone__panel[data-lane="parked"]');
            expect(await parkedPanel.locator('[data-task]').count()).toBe(2);
            expect(await parkedPanel.textContent()).toContain('Reprint the old manual');
            expect(await tab.locator('.fy-board-phone__chip[data-lane="parked"]').textContent()).toContain('2');
            expect(await tab.locator('.fy-board-phone__chip[data-lane="doing"]').textContent()).toContain('3');
            // A legacy task (stored under an old lane) shows under the chip of the Work lane it stands in, and each chip counts it.
            await tab.locator('.fy-board-phone__chip[data-lane="doing"]').click();
            const doingPanel = tab.locator('.fy-board-phone__panel[data-lane="doing"]');
            await doingPanel.locator('[data-task]').nth(2).waitFor({ timeout: 5_000 });
            expect(await doingPanel.locator('[data-task]').count()).toBe(3);
            expect(await doingPanel.textContent()).toContain('Port the old importer');
            expect(await doingPanel.textContent()).not.toContain('Reprint the old manual');
            await tab.locator('.fy-board-phone__chip[data-lane="done"]').click();
            const donePanel = tab.locator('.fy-board-phone__panel[data-lane="done"]');
            await donePanel.locator('[data-task]').first().waitFor({ timeout: 5_000 });
            expect(await donePanel.textContent()).toContain('Ship the changelog');
            if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `work-lanes-${name}-${mode}-done.png`) });
            expect(await tab.locator('.fy-board-phone__chip[data-lane="new"]').textContent()).toContain('2');
          } else {
            const names = await tab.locator('.fy-board-lane__name').allTextContents();
            expect(names).toEqual(LANES);
            // Each task stands in the lane its stage says, with its kind chip and stage.
            const doing = tab.locator('.fy-board-lane', { hasText: 'Doing' });
            expect(await doing.locator('[data-task]').count()).toBe(3);
            expect(await doing.locator('[data-seg="kind"]').allTextContents()).toEqual(['make', 'act']);
            // The legacy tasks are drawn where the daemon says they stand: Doing and Done.
            expect(await doing.textContent()).toContain('Port the old importer');
            expect(await doing.textContent()).not.toContain('Reprint the old manual');
            // The snoozed legacy task stands in Parked beside the Work task: Parked 2, Doing 3.
            const parked = tab.locator('.fy-board-lane', { hasText: 'Parked' });
            expect(await parked.locator('[data-task]').count()).toBe(2);
            expect(await parked.textContent()).toContain('Reprint the old manual');
            const done = tab.locator('.fy-board-lane', { hasText: 'Done' });
            expect(await done.textContent()).toContain('Ship the changelog');
            const ready = tab.locator('.fy-board-lane', { hasText: 'Ready' });
            expect(await ready.locator('[data-seg="badge-stalled"]').textContent()).toBe('waiting for a slot');
            expect(await ready.locator('[data-seg="blocked"]').count()).toBe(1);
            const spec = tab.locator('.fy-board-lane', { hasText: 'Spec' });
            expect(await spec.locator('[data-seg="badge-needs-you"]').textContent()).toBe('needs you');
            if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `work-lanes-${name}-${mode}.png`) });
          }

          // The default board leaves Done out and says how many are hidden.
          await tab.goto(`${origin}/?style=studio&mode=${mode}`);
          await tab.waitForSelector('[data-task]', { timeout: 10_000 });
          expect(await tab.locator('[data-count="closed"]').textContent()).toContain('done hidden');
          expect(await tab.locator('.fy-board-lane__name', { hasText: 'Done' }).count()).toBe(0);
        } finally {
          await context.close();
        }
      }, 90_000);
});
