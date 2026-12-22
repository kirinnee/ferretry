/**
 * THE PHONE'S DRAWER LISTS THE FERRETS, in a real browser, over fake data (`fixtures/frame-scene.tsx` with `?list=projects`):
 * the real shell and the stylesheet that ships, with a stand-in list of real-shaped ferrets (the real list is Ferrets' own and is
 * held by its suites); no daemon.
 *
 * The owner's words: "the left side bar, when i open, i dont see any ferrets (on phone), but if i click find an go see
 * ferrets, i can see it". The cause: the drawer drew its list only for the page's own machine, and the Daemons page and
 * device Settings have none (the dock beside it already used the selected machine). The list is now the selected
 * machine's there. Desktop is held to the same list at 1280.
 *
 * Set `FY_LAYOUT_SHOTS_DIR` to keep `<name>.png` shots.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { cells, sceneBuilder, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(60_000);

const shotsDir = process.env.FY_LAYOUT_SHOTS_DIR ?? '';
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-phone-drawer-'));
  const child = Bun.spawn(
    [
      process.execPath,
      sceneBuilder,
      '--out',
      directory,
      '--entry',
      resolve(import.meta.dir, 'fixtures/frame-scene.tsx'),
    ],
    { cwd: import.meta.dir, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the frame scene did not build (${code}):\n${stderr}\n${stdout}`);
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

type Viewport = { readonly name: string; readonly width: number; readonly height: number; readonly phone: boolean };
const PHONE: Viewport = { name: '390', width: 390, height: 844, phone: true };
const WIDE: Viewport = { name: '1280', width: 1_280, height: 800, phone: false };
/** The sample: one phone-light and one desktop-dark by default, every width x scheme under FY_VISUAL_GRID=full. */
const SAMPLE = cells(
  [PHONE, WIDE].flatMap(viewport =>
    (['light', 'dark'] as const).map(mode => ({ viewport, mode, width: viewport.width })),
  ),
);
const modesAt = (viewport: Viewport) => SAMPLE.filter(row => row.viewport === viewport).map(row => row.mode);
// A Galaxy Fold: folded (344 wide), unfolded (673 to 884 wide, either side of the 768 phone/wide line), both ways up.
const FOLD: readonly Viewport[] = [
  [344, 882],
  [882, 344],
  [673, 841],
  [841, 673],
  [768, 1_024],
  [1_024, 768],
  [884, 1_104],
  [1_104, 884],
].map(([width, height]) => ({
  name: `${width}x${height}`,
  width: width as number,
  height: height as number,
  phone: (width as number) < 768,
}));

/** Opens the scene on a machine's page, then moves to `path` the way a tap in the app does (no reload). */
const open = async (viewport: Viewport, path: string, mode: 'light' | 'dark' = 'light', menu = viewport.phone) => {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    colorScheme: mode,
    deviceScaleFactor: viewport.phone ? 2 : 1,
    hasTouch: viewport.phone,
    isMobile: viewport.phone,
  });
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const tab = await context.newPage();
  tab.setDefaultTimeout(8_000);
  await tab.goto(`${origin}/d/ws/board?theme=studio-${mode}&relay=0&list=projects`);
  await tab.waitForSelector('.fy-main');
  if (path !== '/d/ws/board') {
    await tab.evaluate(to => {
      history.pushState({}, '', to);
      dispatchEvent(new PopStateEvent('popstate'));
    }, path);
    await tab.waitForFunction(to => location.pathname === to, path);
  }
  if (menu) {
    await tab.click('button[aria-label^="Menu"]');
    await tab.waitForSelector('.fy-drawer--overlay');
  }
  return { tab, close: async () => await context.close() };
};

const shotOf = async (tab: Page, name: string): Promise<void> => {
  if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${name}.png`) });
};

/** What the drawer's list holds and where it sits, in one read. */
const measure = async (tab: Page) =>
  await tab.evaluate(() => {
    const drawer = document.querySelector('.fy-drawer')?.getBoundingClientRect();
    const rows = [...document.querySelectorAll('.fy-drawer [data-sbar-session]')].map(row => {
      const box = row.getBoundingClientRect();
      return { id: row.getAttribute('data-sbar-session') ?? '', top: box.top, bottom: box.bottom, height: box.height };
    });
    const folders = [...document.querySelectorAll('.fy-drawer .fy-sbar__project')].map(node => node.textContent ?? '');
    return {
      slot: document.querySelector('.fy-drawer__list') !== null,
      listHeight: document.querySelector('.fy-drawer [data-ferret-list]')?.getBoundingClientRect().height ?? 0,
      drawerTop: drawer?.top ?? 0,
      drawerBottom: drawer?.bottom ?? 0,
      rows,
      folders,
    };
  });

const ACTIVE = ['zoe-1', 'kai-1', 'hadi-1', 'piper-1'];
const ENDED = ['ora-1', 'juno-1'];

describe('exactly ONE ferret list is on screen at every width, the Ferrets page included', () => {
  // The owner dislikes the mess of the same list twice: at 768 and up the wide drawer holds the list on every page, so the
  // Ferrets page points at it instead of drawing its own. Below 768 the drawer is shut and the page keeps its own list.
  const WIDTHS = [344, 673, 768, 884, 1_280].map(
    (width): Viewport => ({ name: String(width), width, height: 900, phone: width < 768 }),
  );
  const visibleLists = async (tab: Page) =>
    await tab.evaluate(
      () =>
        [...document.querySelectorAll('[data-ferret-list]')].filter(node => {
          const box = node.getBoundingClientRect();
          return box.width > 0 && box.height > 0 && getComputedStyle(node).visibility !== 'hidden';
        }).length,
    );
  for (const viewport of WIDTHS)
    for (const path of ['/d/ws/ferrets', '/d/ws/board'])
      it(`${viewport.name}: on ${path} one list is visible`, async () => {
        // A phone's other pages have the list only inside the opened menu; the Ferrets page draws its own list under a shut one.
        const { tab, close } = await open(viewport, path, 'light', viewport.phone && path === '/d/ws/board');
        try {
          await tab.waitForSelector('[data-ferret-list]', { timeout: 3_000 }).catch(() => undefined);
          await shotOf(tab, `one-list-${viewport.name}-${path.split('/').at(-1)}`);
          expect(await visibleLists(tab), 'one ferret list').toBe(1);
        } finally {
          await close();
        }
      });
  it('1280: the Ferrets page says where the list is, in light and dark', async () => {
    for (const mode of modesAt(WIDE)) {
      const { tab, close } = await open(WIDE, '/d/ws/ferrets', mode);
      try {
        await tab.waitForSelector('.fy-drawer [data-sbar-session]', { timeout: 3_000 }).catch(() => undefined);
        await shotOf(tab, `one-list-1280-ferrets-${mode}`);
        expect(await tab.locator('.fy-main').innerText()).toContain('Your ferrets are in the side bar');
      } finally {
        await close();
      }
    }
  });
  it('390: the Ferrets page keeps its own list under a shut menu, in light and dark', async () => {
    for (const mode of modesAt(PHONE)) {
      const { tab, close } = await open(PHONE, '/d/ws/ferrets', mode, false);
      try {
        await tab.waitForSelector('[data-ferret-list]', { timeout: 3_000 }).catch(() => undefined);
        await shotOf(tab, `one-list-390-ferrets-${mode}`);
        expect(await visibleLists(tab)).toBe(1);
      } finally {
        await close();
      }
    }
  });
});

describe('the drawer lists the ferrets at every Fold width, on every page, the Ferrets page included', () => {
  // The owner's Fold: "the ferrets still dont appear on the <== bar". The <== bar is the WIDE drawer (an unfolded Fold is 841 to 884
  // wide), and on the Ferrets page itself it drew no list at all.
  for (const viewport of FOLD)
    for (const path of ['/', '/d/ws/board', '/d/ws/ferrets'])
      it(`${viewport.name}: on ${path} the drawer's list holds every ferret`, async () => {
        const { tab, close } = await open(viewport, path);
        try {
          await tab.waitForSelector('.fy-drawer [data-sbar-session]', { timeout: 3_000 }).catch(() => undefined);
          const seen = await measure(tab);
          await shotOf(tab, `fold-${viewport.name}-${path === '/' ? 'daemons' : path.split('/').at(-1)}`);
          expect(seen.slot, 'the list slot is drawn').toBe(true);
          expect(seen.rows.map(row => row.id).sort(), 'every ferret is a row').toEqual([...ACTIVE, ...ENDED].sort());
        } finally {
          await close();
        }
      });
});

describe('the drawer lists the ferrets', () => {
  const cases = [
    { viewport: PHONE, path: '/', page: 'the Daemons page' },
    { viewport: PHONE, path: '/d/ws/board', page: "a machine's page" },
    { viewport: WIDE, path: '/', page: 'the Daemons page' },
    { viewport: WIDE, path: '/d/ws/board', page: "a machine's page" },
    { viewport: PHONE, path: '/d/ws/ferrets', page: 'the Ferrets page' },
    { viewport: WIDE, path: '/d/ws/ferrets', page: 'the Ferrets page' },
  ] as const;
  for (const { viewport, path, page } of cases)
    for (const mode of modesAt(viewport))
      it(`${viewport.name}, ${mode}: on ${page} the drawer's list holds the active and the ended ferrets, in their projects`, async () => {
        const { tab, close } = await open(viewport, path, mode);
        try {
          // A drawer with no list never gets a row: wait a moment, shoot what is there, and let the checks below say so.
          await tab.waitForSelector('.fy-drawer [data-sbar-session]', { timeout: 3_000 }).catch(() => undefined);
          const seen = await measure(tab);
          await shotOf(
            tab,
            `phone-drawer-${viewport.name}-${path === '/' ? 'daemons' : path.split('/').at(-1)}-${mode}`,
          );
          expect(seen.slot, 'the list slot is drawn').toBe(true);
          expect(seen.rows.map(row => row.id).sort(), 'every ferret is a row').toEqual([...ACTIVE, ...ENDED].sort());
          expect(seen.folders.sort(), 'one group per project').toEqual(
            ['ferretry', 'ledger', 'notes', 'search'].sort(),
          );
          expect(seen.listHeight, 'the list has a real height').toBeGreaterThan(150);
          for (const row of seen.rows) {
            expect(row.height, `${row.id} has a height`).toBeGreaterThan(20);
            expect(row.top, `${row.id} is under the drawer's top`).toBeGreaterThanOrEqual(seen.drawerTop);
            expect(row.bottom, `${row.id} is above the drawer's foot`).toBeLessThanOrEqual(seen.drawerBottom);
          }
        } finally {
          await close();
        }
      });
});
