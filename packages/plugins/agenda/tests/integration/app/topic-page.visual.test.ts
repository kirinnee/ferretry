/**
 * THE TOPIC PAGE in a real browser (Work E16): the header with its health line, the five tabs (the fifth is visible on a 390 px
 * phone), the Tasks tab in lanes with a child under its parent, a Decisions row with its answer buttons and what it frees, and
 * an empty tab. Phone and desktop, light and dark; fake data only. Set `FY_G5_SHOTS_DIR` to keep `topic-page-<width>-<mode>-<tab>.png`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser } from 'playwright-core';

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_G5_SHOTS_DIR ?? '';

let browser: Browser;
let built = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  built = await mkdtemp(join(tmpdir(), 'ferretry-topic-page-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', built, '--entry', 'fixtures/topic-page-scene.tsx'],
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
  if (code !== 0) throw new Error(`the topic page scene did not build (${code}):\n${stderr}\n${stdout}`);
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
  if (built !== '') await rm(built, { force: true, recursive: true });
});

const SIZES = [
  { name: '390', width: 390, height: 844, scale: 2 },
  { name: '1280', width: 1_280, height: 900, scale: 1 },
] as const;

describe('the topic page', () => {
  for (const { name, width, height, scale } of SIZES)
    for (const mode of ['light', 'dark'] as const)
      it(`draws the header, five tabs, tasks in lanes, decisions with a spec gate, an empty tab and the log with what the tasks did (${name}, ${mode})`, async () => {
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
          await tab.goto(`${origin}/?theme=studio-${mode}`);
          await tab.waitForSelector('h1', { timeout: 10_000 });
          const shot = async (id: string): Promise<void> => {
            if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `topic-page-${name}-${mode}-${id}.png`) });
          };
          const noSideScroll = async (): Promise<void> =>
            expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

          // Header: the topic's words and the health line the Board draws beside them.
          expect(await tab.locator('h1').textContent()).toBe('Ship the topic page');
          expect(await tab.locator('.fy-topic__meta [data-health="at-risk"]').textContent()).toContain('At risk');
          // Five tabs, the fifth fully inside the screen (the defect the first render check found at 390).
          const tabs = tab.locator('[role="tab"]');
          expect(await tabs.allTextContents()).toEqual(['Now', 'Tasks', 'Decisions3', 'Watches', 'Log']);
          const last = await tabs.nth(4).boundingBox();
          expect(last !== null && last.x >= 0 && last.x + last.width <= width).toBe(true);
          await noSideScroll();
          await shot('now');

          // Tasks: the lanes, a child one step in and named.
          await tabs.nth(1).click();
          await tab.waitForSelector('[data-topic-tasks]', { timeout: 5_000 });
          expect(await tab.locator('.fy-board-lane__name').allTextContents()).toEqual(['Spec', 'Doing', 'Done']);
          const parent = await tab.locator('[data-task="F2"]').boundingBox();
          const child = await tab.locator('[data-task="F3"]').boundingBox();
          expect(parent !== null && child !== null && child.x > parent.x).toBe(true);
          await noSideScroll();
          await shot('tasks');

          // Decisions: the one the board ranks first (it frees two tasks) leads, each with its answer buttons.
          await tabs.nth(2).click();
          await tab.waitForSelector('[data-decisions] [data-agenda] button', { timeout: 5_000 });
          expect(
            await tab
              .locator('[data-decisions] > [data-agenda]')
              .evaluateAll(rows => rows.map(row => row.getAttribute('data-agenda'))),
          ).toEqual(['A3', 'A2', 'A5']);
          expect(await tab.locator('[data-agenda="A3"] [data-frees]').textContent()).toBe(
            'Answering this frees 2 tasks.',
          );
          expect(await tab.locator('[data-agenda="A2"] button').allTextContents()).toEqual(['Yes', 'No', 'Later']);
          const buttons = await tab.locator('[data-agenda="A2"] button').evaluateAll(each =>
            each.map(button => {
              const box = button.getBoundingClientRect();
              return box.left >= 0 && box.right <= window.innerWidth;
            }),
          );
          expect(buttons.every(Boolean)).toBe(true);
          // A spec gate: the version it waits on and an Approve in place, drawn in the primary style; the agenda's own Approve is gone
          // (the panel answers it), so the row keeps Change, Not now and Later.
          const gate = tab.locator('[data-agenda="A5"] [data-spec-gate="F1"]');
          expect(await gate.textContent()).toContain('Spec version 2 of &F1');
          expect(await gate.locator('button').textContent()).toBe('Approve version 2');
          // The row drops its own Approve one render after the gate appears; reading at once lost that race on CI (train 15).
          await tab.waitForFunction(
            () =>
              ![...document.querySelectorAll('[data-agenda="A5"] .fy-topic__answers button')].some(
                button => button.textContent === 'Approve',
              ),
            undefined,
            { timeout: 5_000 },
          );
          expect(await tab.locator('[data-agenda="A5"] .fy-topic__answers button').allTextContents()).toEqual([
            'Change',
            'Not now',
            'Later',
          ]);
          const approve = await gate.locator('button').boundingBox();
          expect(approve !== null && approve.x >= 0 && approve.x + approve.width <= width).toBe(true);
          expect(approve !== null && approve.height >= 28).toBe(true);
          await noSideScroll();
          await shot('decisions');

          // An empty tab says so in a sentence.
          await tabs.nth(3).click();
          await tab.waitForSelector('[data-empty="agenda.topic-watches"]', { timeout: 5_000 });
          expect(await tab.locator('[data-empty="agenda.topic-watches"]').textContent()).toContain(
            'No watch is running',
          );
          await noSideScroll();
          await shot('watches');

          // Log: what the tasks did and the agenda that ended, newest first, one list; a long task title wraps instead of widening the page.
          await tabs.nth(4).click();
          await tab.waitForSelector('[data-log] [data-task]', { timeout: 5_000 });
          expect(
            await tab
              .locator('[data-log] li')
              .evaluateAll(rows => rows.map(row => row.getAttribute('data-task') ?? row.getAttribute('data-agenda'))),
          ).toEqual(['F2', 'F1', 'F3', 'A4', 'A6', 'A7']);
          // How an ended agenda ENDED is worded from its close reason: an approved spec's agenda reads "approved", never "dismissed".
          const ended = (await tab.locator('[data-log] [data-agenda="A6"]').textContent()) ?? '';
          expect(ended).toContain('approved · ');
          expect(ended).not.toContain('dismissed');
          // The owner's Not now on a spec reads what came of it, not "answered".
          const parked = (await tab.locator('[data-log] [data-agenda="A7"]').textContent()) ?? '';
          expect(parked).toContain('not now · ');
          expect(parked).not.toContain('answered');
          expect(await tab.locator('[data-log] [data-task="F1"]').textContent()).toContain(
            'spec version 2 approved by the owner',
          );
          await noSideScroll();
          await shot('log');
        } finally {
          await context.close();
        }
      }, 90_000);
});
