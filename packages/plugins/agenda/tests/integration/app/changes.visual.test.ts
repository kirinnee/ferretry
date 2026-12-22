/**
 * "WHAT CHANGED" in a real browser (Work wiring E20b), over a scripted machine: at 390 and 1280 px, light and dark, a topic with a
 * changed tab and an agenda with a changed premise. The control appears, opens the old words beside (wide) or above (phone) the new
 * ones, the keyboard stays on the control, nothing scrolls sideways, opening it moves nothing above it, and the two sides are drawn
 * in different theme colours.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtemp, readFile, rm as removeTree } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cells, sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser } from 'playwright-core';

const packageRoot = import.meta.dir;

let browser: Browser;
let built = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  built = await mkdtemp(join(tmpdir(), 'ferretry-changes-'));
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', built, '--entry', 'fixtures/changes-scene.tsx'], {
    cwd: packageRoot,
    stderr: 'pipe',
    stdout: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the changes scene did not build (${code}):\n${stderr}\n${stdout}`);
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
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (built !== '') await removeTree(built, { force: true, recursive: true });
});

const SIZES = [
  { name: '1280', width: 1_280, height: 800, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;
const THEMES = ['studio-light', 'studio-dark'] as const;
// The default run samples phone-light and desktop-dark; `FY_VISUAL_GRID=full` runs every cell. Every state still runs.
const CELLS = cells(
  SIZES.flatMap(size => THEMES.map(theme => ({ ...size, theme, scheme: theme === 'studio-dark' ? 'dark' : 'light' }))),
);

describe('What changed on a page that stays open', () => {
  for (const kind of ['topic', 'agenda'] as const)
    it.concurrent(`a ${kind} opened on its first version shows the control when it is rewritten, a premise-only rewrite included`, async () => {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const origin = server?.url.origin ?? '';
      await context.route('**/*', async route =>
        new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
      );
      const page = await context.newPage();
      try {
        await page.goto(`${origin}/?theme=studio-light&kind=${kind}&rewrite=1`);
        await page.waitForSelector('.fy-ask-page__title');
        await page.waitForSelector('html[data-settled-v1]', { state: 'attached' });
        // Two frames: what the settled read set has been drawn.
        await page.evaluate(
          () => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
        );
        expect(await page.locator('[data-what-changed] button').count(), 'written once: no control').toBe(0);
        await page.evaluate(() => (window as unknown as { fyRewrite: () => void }).fyRewrite());
        await page.waitForSelector('[data-what-changed] button', { timeout: 10_000 });
        await page.click('[data-what-changed] button');
        await page.waitForSelector('.fy-changes__group');
        expect(await page.locator('[data-change="premise"]').count()).toBe(1);
        const shots = process.env.FY_RENDER_SHOTS;
        if (shots !== undefined) await page.screenshot({ path: join(shots, `rewrite-${kind}.png`), fullPage: true });
      } finally {
        await context.close();
      }
    }, 60_000);
});

describe('What changed', () => {
  for (const { theme, ...size } of CELLS)
    for (const kind of ['topic', 'agenda'] as const)
      it.concurrent(`a ${kind} opens its diff at ${size.name} px in ${theme}`, async () => {
        const context = await browser.newContext({
          viewport: { width: size.width, height: size.height },
          deviceScaleFactor: size.phone ? 2 : 1,
          hasTouch: size.phone,
          isMobile: size.phone,
        });
        const origin = server?.url.origin ?? '';
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const page = await context.newPage();
        try {
          await page.goto(`${origin}/?theme=${theme}&kind=${kind}`);
          await page.waitForSelector('[data-what-changed] button');
          const header = await page.evaluate(
            () => document.querySelector('.fy-ask-page__title')?.getBoundingClientRect().top,
          );
          await page.focus('[data-what-changed] button');
          await page.keyboard.press('Enter');
          await page.waitForSelector('.fy-changes__group');
          await page.waitForFunction(
            () => document.querySelectorAll('.fy-changes__side [data-fy-work-prose]').length > 0,
          );
          const read = await page.evaluate(() => {
            const sides = [...document.querySelectorAll<HTMLElement>('.fy-changes__side')];
            const group = document.querySelector<HTMLElement>('.fy-changes__group');
            return {
              focus: document.activeElement?.textContent,
              expanded: document.activeElement?.getAttribute('aria-expanded'),
              title: document.querySelector('.fy-ask-page__title')?.getBoundingClientRect().top,
              scrollWidth: document.documentElement.scrollWidth,
              innerWidth: window.innerWidth,
              columns: group === null ? '' : getComputedStyle(group).gridTemplateColumns.split(' ').length,
              before: sides.find(side => side.dataset.side === 'before') !== undefined,
              after: sides.find(side => side.dataset.side === 'after') !== undefined,
              beforeBackground: getComputedStyle(document.querySelector('[data-side="before"]') as Element)
                .backgroundColor,
              afterBackground: getComputedStyle(document.querySelector('[data-side="after"]') as Element)
                .backgroundColor,
              labels: [...document.querySelectorAll('.fy-changes__label')].map(node => node.textContent),
              overflow: sides.some(side => side.getBoundingClientRect().right > window.innerWidth),
            };
          });
          expect(read.focus, 'the keyboard stays on the control').toBe('What changed');
          expect(read.expanded).toBe('true');
          expect(read.title, 'opening it moves nothing above it').toBe(header);
          expect(read.scrollWidth, 'nothing scrolls sideways').toBeLessThanOrEqual(read.innerWidth);
          expect(read.overflow, 'no side is clipped off the screen').toBe(false);
          expect(read.before && read.after).toBe(true);
          expect(read.beforeBackground, 'removed and added read in different colours').not.toBe(read.afterBackground);
          expect(read.columns, size.phone ? 'stacked on a phone' : 'side by side when wide').toBe(size.phone ? 1 : 2);
          expect(read.labels).toEqual(
            kind === 'topic' ? ['Premise', 'Tab: Status', 'Tab: Risks (new)'] : ['Premise', 'Where we are'],
          );
          const shots = process.env.FY_RENDER_SHOTS;
          if (shots !== undefined)
            await page.screenshot({ path: join(shots, `${size.name}-${theme}-${kind}.png`), fullPage: true });
        } finally {
          await context.close();
        }
      }, 60_000);
});
