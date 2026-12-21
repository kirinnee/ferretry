/**
 * THE MERGE BAR when the project's repo order holds a pull request back (`fixtures/merge-order-scene.tsx`): the wait in
 * words, the "Merge anyway…" button, the ask with "Not now", and the plain bar beside it for comparison, at 1280 and 390
 * wide, light and dark, in a real browser over fake data. No network: the browser may reach nothing but the scene.
 *
 * Set `FY_MERGE_SHOTS_DIR` to keep `<viewport>-<theme>-<step>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser, BrowserContext, Page } from 'playwright-core';

setDefaultTimeout(90_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_MERGE_SHOTS_DIR ?? '';

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-merge-order-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/merge-order-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the merge scene did not build (${code}):\n${stderr}\n${stdout}`);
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

const VARIANTS = [
  { name: '1280-light', width: 1_280, phone: false, scheme: 'light' },
  { name: '1280-dark', width: 1_280, phone: false, scheme: 'dark' },
  { name: '390-light', width: 390, phone: true, scheme: 'light' },
  { name: '390-dark', width: 390, phone: true, scheme: 'dark' },
] as const;

async function open(
  variant: (typeof VARIANTS)[number],
  state: string,
): Promise<{ context: BrowserContext; tab: Page; problems: string[] }> {
  const context = await browser.newContext({
    viewport: { width: variant.width, height: 700 },
    deviceScaleFactor: variant.phone ? 2 : 1,
    hasTouch: variant.phone,
    isMobile: variant.phone,
    colorScheme: variant.scheme,
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  const problems: string[] = [];
  tab.on('pageerror', error => problems.push(error.message));
  await tab.goto(`${origin}/?theme=studio-${variant.scheme}&state=${state}`);
  await tab.waitForFunction(() => document.querySelector('[data-merge-button]')?.textContent?.includes('@octo-fake'));
  await tab.waitForFunction(
    () => (document.querySelector('[data-merge-button]') as HTMLButtonElement | null)?.disabled === false,
  );
  return { context, tab, problems };
}

const shot = async (tab: Page, variant: (typeof VARIANTS)[number], step: string) => {
  await tab.mouse.move(0, 0);
  await tab.waitForTimeout(300);
  if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${variant.name}-${step}.png`), fullPage: true });
};
const noSideways = async (tab: Page) =>
  expect(
    await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    'no sideways scroll',
  ).toBeLessThanOrEqual(0);
/** On a phone every control keeps a touch-sized target (the design system's `min-h-control`, 44 px); a desktop is denser. */
const tall = async (tab: Page, variant: (typeof VARIANTS)[number]) => {
  if (!variant.phone) return;
  expect(
    await tab.evaluate(() =>
      [...document.querySelectorAll('button')].every(button => button.getBoundingClientRect().height >= 44),
    ),
    'controls keep their height',
  ).toBe(true);
};
/** No sentence is cut off: the order text and its box are as wide as what they hold, and the whole bar stays inside the viewport. */
const unclipped = async (tab: Page) =>
  expect(
    await tab.evaluate(() =>
      [...document.querySelectorAll('[data-merge-order], [data-merge-order] *')].every(
        node => node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().right <= innerWidth + 1,
      ),
    ),
    'nothing is clipped',
  ).toBe(true);
/** What the render check reports: the smallest control, the sentence, and the shot (printed so a remote run's log carries it). */
const measured = async (tab: Page, variant: (typeof VARIANTS)[number], state: string) => {
  const found = await tab.evaluate(() => ({
    smallest: Math.min(
      ...[...document.querySelectorAll('button')].map(button => button.getBoundingClientRect().height),
    ),
    words: (document.querySelector('[data-merge-order]') as HTMLElement | null)?.innerText.length ?? 0,
    height: (document.querySelector('[data-merge-scene]') as HTMLElement).getBoundingClientRect().height,
  }));
  process.stderr.write(
    `MEASURE ${variant.name} ${state} smallest-button=${String(Math.round(found.smallest))}px words=${String(found.words)} chars bar-height=${String(Math.round(found.height))}px\n`,
  );
};
/** A small JPEG of the bar (`<viewport>-<theme>-<state>.jpg` in `FY_MERGE_SHOTS_DIR`), small enough for a run on a server to hand back. */
const inline = async (tab: Page, variant: (typeof VARIANTS)[number], state: string) => {
  if (shotsDir === '') return;
  // Let the button's colour transition finish: a shot taken straight after a click shows it half-way, which looks disabled.
  await tab.mouse.move(0, 0);
  await tab.waitForTimeout(400);
  const box = await tab.locator('[data-merge-scene]').boundingBox();
  if (box === null) return;
  const clip = { x: 0, y: Math.max(0, box.y - 8), width: variant.width, height: Math.ceil(box.height) + 16 };
  await tab.screenshot({
    path: join(shotsDir, `${variant.name}-${state}.jpg`),
    type: 'jpeg',
    quality: 60,
    scale: 'css',
    clip,
  });
};

describe('the merge bar and the project’s repo order', () => {
  for (const variant of VARIANTS) {
    it(`${variant.name}: the wait in words, the ask with "Not now", and the plain bar beside it`, async () => {
      const held = await open(variant, 'held');
      try {
        expect(await held.tab.locator('[data-merge-order]').innerText()).toContain('argon-demo#12');
        expect(await held.tab.locator('[data-merge-button]').innerText()).toContain('Merge anyway as @octo-fake…');
        await noSideways(held.tab);
        await tall(held.tab, variant);
        await shot(held.tab, variant, '1-held');
        await held.tab.locator('[data-merge-button]').click();
        await held.tab.waitForSelector('[data-merge-cancel]');
        expect(await held.tab.locator('[data-merge-order]').innerText()).toContain('Merge it anyway?');
        await noSideways(held.tab);
        await tall(held.tab, variant);
        await shot(held.tab, variant, '2-asking');
        expect(held.problems).toEqual([]);
      } finally {
        await held.context.close();
      }
      for (const kind of ['task', 'task-more'] as const) {
        const tasked = await open(variant, kind);
        try {
          const words = await tasked.tab.locator('[data-merge-order]').innerText();
          if (kind === 'task') expect(words).toContain('&F2 waits on &F1 (stack-after)');
          else {
            expect(words).toContain('and 22 more');
            expect(words).toContain('fy task merge-gate');
            expect(words.length).toBeLessThanOrEqual(1_100);
          }
          expect(await tasked.tab.locator('[data-merge-button]').innerText()).toContain('Merge anyway as @octo-fake…');
          await noSideways(tasked.tab);
          await unclipped(tasked.tab);
          await tall(tasked.tab, variant);
          await measured(tasked.tab, variant, kind);
          await shot(tasked.tab, variant, `5-${kind}`);
          await inline(tasked.tab, variant, kind);
          await tasked.tab.locator('[data-merge-button]').click();
          await tasked.tab.waitForSelector('[data-merge-cancel]');
          await noSideways(tasked.tab);
          await unclipped(tasked.tab);
          await tall(tasked.tab, variant);
          await measured(tasked.tab, variant, `${kind}-asking`);
          await inline(tasked.tab, variant, `${kind}-asking`);
          expect(tasked.problems).toEqual([]);
        } finally {
          await tasked.context.close();
        }
      }
      const queue = await open(variant, 'queue-held');
      try {
        expect(await queue.tab.locator('[data-merge-button]').innerText()).toContain('Join the queue anyway');
        await noSideways(queue.tab);
        await shot(queue.tab, variant, '3-queue-held');
      } finally {
        await queue.context.close();
      }
      const plain = await open(variant, 'plain');
      try {
        expect(await plain.tab.locator('[data-merge-order]').count()).toBe(0);
        await noSideways(plain.tab);
        await shot(plain.tab, variant, '4-plain');
      } finally {
        await plain.context.close();
      }
    });
  }
});
