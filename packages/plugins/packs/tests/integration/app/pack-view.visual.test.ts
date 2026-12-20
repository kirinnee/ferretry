/**
 * THE PACK VIEW in a real browser, on a phone and a desktop, in light and dark, over a fake client
 * (`fixtures/pack-view-scene.tsx`): the real panel and the stylesheet that ships; no daemon, fake data only.
 *
 * It checks what a screenshot is for: nothing scrolls sideways, every card is whole, two cards never overlap, a big pack
 * (60 live, 300 ended) is bounded and says how many it holds back, and the last-report sheet opens. Set
 * `FY_PACK_VIEW_SHOTS_DIR` to keep `<viewport>-<scheme>-<view>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_PACK_VIEW_SHOTS_DIR ?? '';

let browser: Awaited<ReturnType<typeof sharedChromium>>;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

const build = async (): Promise<{ readonly css: string; readonly js: string }> => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-pack-view-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/pack-view-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  return { css: await readFile(manifest.css, 'utf8'), js: await readFile(manifest.js, 'utf8') };
};

beforeAll(async () => {
  browser = await sharedChromium();
  const { css, js } = await build();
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
}, 240_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 800, panel: 1_040, phone: false },
  { name: '390', width: 390, height: 844, panel: 390, phone: true },
] as const;

const open = async (
  viewport: (typeof VIEWPORTS)[number],
  scheme: 'light' | 'dark',
  pack: 'mockup' | 'big' | 'empty',
  width: number = viewport.panel,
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
  const tab = await context.newPage();
  await tab.goto(`${origin}/?theme=studio-${scheme}&pack=${pack}&w=${width}`);
  await tab.waitForSelector('[data-pack-summary]');
  await tab.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  return { context, tab };
};

const shoot = async (
  tab: Awaited<ReturnType<typeof open>>['tab'],
  name: string,
  viewport: (typeof VIEWPORTS)[number],
) => {
  if (shotsDir === '') return;
  // The shell's body is its own scroller, so size the window to the content (as the Settings test does) to paint all of it.
  const height = await tab.evaluate(() =>
    Math.max(
      document.documentElement.scrollHeight,
      document.body.scrollHeight,
      document.getElementById('root')?.scrollHeight ?? 0,
    ),
  );
  await tab.setViewportSize({ width: viewport.width, height: Math.min(height, 6_000) });
  await tab.screenshot({ path: join(shotsDir, name) });
};

const sideways = async (tab: Awaited<ReturnType<typeof open>>['tab']): Promise<number> =>
  await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

describe('the Pack view', () => {
  for (const viewport of VIEWPORTS)
    for (const scheme of ['light', 'dark'] as const)
      it(`draws the five-ferret pack whole, with no sideways scroll (${viewport.name}, ${scheme})`, async () => {
        const { context, tab } = await open(viewport, scheme, 'mockup');
        try {
          const text = (await tab.evaluate(() => document.body.innerText)).toLowerCase();
          for (const word of [
            '5 ferrets',
            '$19.53',
            'ledger',
            'last reported',
            'state changes',
            'i need your call',
            'tobi’s #3874: ci failing',
          ])
            expect(text).toContain(word);
          expect(await sideways(tab), 'the page does not scroll sideways').toBeLessThanOrEqual(0);
          if (viewport.phone) {
            expect(await tab.locator('[data-pack-list] [data-pack-row]').count()).toBe(5);
            expect(await tab.locator('[data-pack-canvas]').count()).toBe(0);
          } else {
            expect(await tab.locator('[data-pack-node]').count()).toBe(5);
            const boxes = await tab.evaluate(() =>
              [...document.querySelectorAll('[data-pack-node]')].map(node => {
                const r = node.getBoundingClientRect();
                return { id: (node as HTMLElement).dataset.packNode, l: r.left, t: r.top, r: r.right, b: r.bottom };
              }),
            );
            for (const a of boxes)
              for (const b of boxes)
                if ((a.id ?? '') < (b.id ?? ''))
                  expect(
                    a.r <= b.l || b.r <= a.l || a.b <= b.t || b.b <= a.t,
                    `${a.id} and ${b.id} do not overlap`,
                  ).toBe(true);
            await tab.hover('[data-pack-node="f-wren"]');
            await tab.waitForSelector('[data-pack-tip]');
          }
          await shoot(tab, `${viewport.name}-${scheme}-pack.png`, viewport);
        } finally {
          await context.close();
        }
      });

  it('opens the last-report sheet from a row on a phone, with Open chat and Reply', async () => {
    const phone = VIEWPORTS[1];
    const { context, tab } = await open(phone, 'light', 'mockup');
    try {
      await tab.locator('[data-pack-list] [data-pack-row="f-wren"] .fy-pk-prow-main').click({ button: 'right' });
      await tab.waitForSelector('[data-pack-sheet="f-wren"]');
      const buttons = await tab.locator('.fy-pk-sheet-actions button').allInnerTexts();
      expect(buttons).toEqual(['Open chat', 'Reply']);
      // The sheet is fixed to the window, so it is shot at the window's own size.
      await tab.waitForTimeout(500); // the sheet slides in
      if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, '390-light-sheet.png') });
    } finally {
      await context.close();
    }
  });

  for (const viewport of VIEWPORTS)
    it(`bounds a pack of 60 live and 300 ended ferrets and says how many it holds back (${viewport.name})`, async () => {
      const { context, tab } = await open(viewport, 'light', 'big');
      try {
        expect(await tab.locator('[data-pack-hidden]').innerText()).toBe('300 ended hidden');
        expect(await tab.locator('[data-pack-list] [data-pack-row]').count()).toBe(viewport.phone ? 60 : 60);
        expect(await tab.locator('[data-pack-held="list"]').innerText()).toContain('more ferrets not shown');
        expect(await sideways(tab)).toBeLessThanOrEqual(0);
        await shoot(tab, `${viewport.name}-light-big-list.png`, viewport);
        if (!viewport.phone) {
          await tab.getByRole('radio', { name: 'Tree' }).click();
          await tab.waitForSelector('[data-pack-node]');
          expect(await tab.locator('[data-pack-node]').count()).toBe(61);
          await tab.getByRole('button', { name: 'Show ended' }).click();
          await tab.waitForFunction(() => document.querySelectorAll('[data-pack-node]').length === 150);
          expect(await tab.locator('[data-pack-held="canvas"]').innerText()).toContain('211 more ferrets not shown');
          await shoot(tab, `${viewport.name}-light-big-tree.png`, viewport);
        }
      } finally {
        await context.close();
      }
    });

  it('says plainly that a lead with no sub-ferrets has none', async () => {
    const { context, tab } = await open(VIEWPORTS[0], 'light', 'empty');
    try {
      expect(await tab.locator('[data-pack-empty]').innerText()).toContain('has no sub-ferrets yet');
    } finally {
      await context.close();
    }
  });

  it('lays out in the middle width (a 700 px column) without sideways scroll', async () => {
    const { context, tab } = await open(VIEWPORTS[0], 'dark', 'mockup', 700);
    try {
      expect(await tab.locator('[data-pack-panel]').getAttribute('data-layout')).toBe('mid');
      expect(await sideways(tab)).toBeLessThanOrEqual(0);
      await shoot(tab, '700-dark-pack.png', VIEWPORTS[0]);
    } finally {
      await context.close();
    }
  });
});
