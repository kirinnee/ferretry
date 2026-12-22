/**
 * THE FERRET LIST IS COMPACT, in a real browser over fake data (`fixtures/compact-list-scene.tsx`) at 390 and 1280, light and
 * dark. The owner: "vertical usage of a lot of these are too much". Each row is ONE line (the status dot, the title, then
 * its marks); a folder suffix is drawn only for a ferret that runs somewhere else than its group; usage is a chip only from
 * 50%; and the ⋯ button's count badge lies fully inside the panel (it was clipped by the panel's edge).
 *
 * The states run side by side (each opens its own page); the width x scheme grid is sampled unless `FY_VISUAL_GRID=full`.
 * Set `FY_COMPACT_LIST_SHOTS_DIR` to keep `<viewport>-<scheme>-<label>.png` (`FY_COMPACT_LIST_LABEL`, default `after`).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cells, sceneBuilder, settled, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_COMPACT_LIST_SHOTS_DIR ?? '';
const label = process.env.FY_COMPACT_LIST_LABEL ?? 'after';
/** `before` runs this file against the old list to take its screenshots; the compact assertions are for `after` only. */
const asserting = label === 'after';

type Browser = Awaited<ReturnType<typeof sharedChromium>>;

const GRID = [
  { name: '390-light', width: 390, height: 844, phone: true, scheme: 'light' },
  { name: '390-dark', width: 390, height: 844, phone: true, scheme: 'dark' },
  { name: '1280-light', width: 1_280, height: 800, phone: false, scheme: 'light' },
  { name: '1280-dark', width: 1_280, height: 800, phone: false, scheme: 'dark' },
] as const;
// The default run samples the grid (phone-light and desktop-dark); `FY_VISUAL_GRID=full` runs every cell. Every state always runs.
const VARIANTS = cells(GRID);

let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ferretry-compact-list-'));
  const child = Bun.spawn(
    [process.execPath, sceneBuilder, '--out', directory, '--entry', 'fixtures/compact-list-scene.tsx'],
    { cwd: packageRoot, stderr: 'pipe', stdout: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the compact list scene did not build (${code}):\n${stderr}\n${stdout}`);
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
      return new Response(html, { headers: { 'content-type': 'text/html' } });
    },
  });
  browser = await sharedChromium();
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 180_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

describe('the compact ferret list', () => {
  for (const variant of VARIANTS) {
    it.concurrent(`${variant.name}: one line per ferret, a suffix only for the worktree, a chip only when high, the badge inside`, async () => {
      const context = await browser.newContext({
        viewport: { width: variant.width, height: variant.height },
        deviceScaleFactor: variant.phone ? 2 : 1,
        hasTouch: variant.phone,
        isMobile: variant.phone,
        colorScheme: variant.scheme,
      });
      try {
        const tab = await context.newPage();
        tab.setDefaultTimeout(8_000);
        await tab.goto(`${server?.url.origin ?? ''}/?theme=studio-${variant.scheme}`);
        await tab.waitForSelector('[data-sbar-session]');
        await tab.waitForSelector('[data-sbar-options-badge]');
        await settled(tab);
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${variant.name}-${label}.png`) });
        const read = await tab.evaluate(() => {
          const box = (node: Element) => {
            const at = node.getBoundingClientRect();
            return { left: at.left, right: at.right, top: at.top, bottom: at.bottom, height: at.height };
          };
          const drawer = box(document.querySelector('[data-drawer-box]') as Element);
          // Drawn = it has a box AND it lies inside its row's one title line (a part that does not fit wraps below it, clipped).
          const shown = (node: Element | null): boolean => {
            if (node === null || node.getClientRects().length === 0) return false;
            const line = node.closest('.fy-sbar__title');
            if (line === null) return false;
            const at = node.getBoundingClientRect();
            const within = line.getBoundingClientRect();
            return at.width > 0 && at.top >= within.top - 1 && at.bottom <= within.bottom + 1;
          };
          const rows = [...document.querySelectorAll('[data-sbar-session]')].map(row => ({
            id: row.getAttribute('data-sbar-session'),
            height: box(row).height,
            ask: row.querySelector('[data-sbar-ask]')?.getAttribute('title') ?? null,
            // The suffix must be whole (its folder name, never cut to a stub) and the title must keep room to read.
            dirCut: ((node: Element | null) => (node === null ? false : node.scrollWidth > node.clientWidth + 1))(
              row.querySelector('[data-sbar-dir]'),
            ),
            dirWidth: row.querySelector('[data-sbar-dir]')?.getBoundingClientRect().width ?? 0,
            nameWidth: row.querySelector('.fy-sbar__name')?.getBoundingClientRect().width ?? 0,
            dir: row.querySelector('[data-sbar-dir]')?.textContent ?? null,
            chip: row.querySelector('[data-quota-mark]')?.textContent ?? null,
            // the vertical centre of each thing on the title line: all within a few px of one another
            centres: [...row.querySelectorAll('.fy-sbar__name, [data-sbar-dir], [data-quota-mark], [data-sbar-unread]')]
              .filter(shown)
              .map(node => (box(node).top + box(node).bottom) / 2),
          }));
          const badge = box(document.querySelector('[data-sbar-options-badge]') as Element);
          const list = document.querySelector('.fy-sbar__ferrets') as Element;
          return { drawer, rows, badge, listRight: box(list).right, coarse: matchMedia('(pointer: coarse)').matches };
        });
        if (!asserting) return;
        expect(read.coarse, 'the variant has the pointer it names').toBe(variant.phone);
        const ids = read.rows.map(row => row.id);
        expect(ids).toEqual(['f-1', 'f-2', 'f-3', 'f-4', 'f-5']);
        // ONE line, every row (a question is an icon, not a second line): no taller than a line plus its padding (the phone keeps
        // its 44px touch floor).
        const limit = variant.phone ? 48 : 36;
        expect(read.rows[1]?.ask, 'the question is the icon’s tooltip').toBe('Which branch should this go on?');
        for (const row of read.rows) {
          expect(row.height, `${row.id} is one line`).toBeLessThanOrEqual(limit);
          expect(row.height, `${row.id} keeps the 24px target`).toBeGreaterThanOrEqual(24);
          const spread = Math.max(...row.centres) - Math.min(...row.centres);
          expect(spread, `${row.id}: the title, suffix and chip share one line`).toBeLessThanOrEqual(3);
        }
        // At 390 as at 1280 the suffix is its whole folder name and the title still has room to read.
        const worktree = read.rows[2];
        expect(worktree?.dirCut, 'the folder name is not cut to a stub').toBe(false);
        // Either it is whole (its folder name) or it is not drawn at all: never a stub. (A phone's controls take more of the line.)
        expect(worktree?.dirWidth === 0 || (worktree?.dirWidth ?? 0) >= 40, 'the suffix is whole or hidden').toBe(true);
        expect(worktree?.nameWidth ?? 0, 'the title keeps room to read').toBeGreaterThanOrEqual(50);
        // The path: only the worktree differs from its group (`nitroso`).
        expect(read.rows.map(row => row.dir)).toEqual([null, null, 'queue-tab', null, null]);
        // The chip: only the 72% login (f-3, f-4); the 0% ones show none.
        expect(read.rows.map(row => row.chip !== null)).toEqual([false, false, true, true, false]);
        expect(read.rows[2]?.chip).toBe('5h 72%');
        // The ⋯ badge lies fully inside the panel (it was clipped by its edge), and inside the list column.
        expect(read.badge.right, 'badge inside the panel at the right').toBeLessThanOrEqual(read.drawer.right);
        expect(read.badge.left).toBeGreaterThanOrEqual(read.drawer.left);
        expect(read.badge.top, 'badge inside the panel at the top').toBeGreaterThanOrEqual(read.drawer.top);
        expect(read.badge.right).toBeLessThanOrEqual(read.listRight + 0.5);
      } finally {
        await context.close();
      }
    });
  }
});

// THE WORST ROW (review of 4017): a pinned parent with three open sub-ferrets, a Needs-you count and its question, the outdated
// mark and both quota windows high, in a 320px phone's drawer (a 266px row) and in a 280px desktop drawer.
const WORST_GRID = [
  { name: '320-light', width: 320, height: 700, phone: true, scheme: 'light', drawer: '' },
  { name: '320-dark', width: 320, height: 700, phone: true, scheme: 'dark', drawer: '' },
  { name: '1280-light', width: 1_280, height: 800, phone: false, scheme: 'light', drawer: '&width=280px' },
] as const;
const WORST = cells(WORST_GRID);

describe('the worst row', () => {
  for (const variant of WORST) {
    it.concurrent(`${variant.name}: the controls stay on their own line, nothing overlaps them, the title keeps room`, async () => {
      const context = await browser.newContext({
        viewport: { width: variant.width, height: variant.height },
        deviceScaleFactor: variant.phone ? 2 : 1,
        hasTouch: variant.phone,
        isMobile: variant.phone,
        colorScheme: variant.scheme,
      });
      try {
        const tab = await context.newPage();
        tab.setDefaultTimeout(8_000);
        await tab.goto(`${server?.url.origin ?? ''}/?theme=studio-${variant.scheme}&worst=1${variant.drawer}`);
        await tab.waitForSelector('[data-sbar-session="c3"]');
        // A fine pointer shows pin and ⋯ on hover: hover the parent so every control is drawn.
        if (!variant.phone) await tab.hover('[data-sbar-session="p"]');
        await settled(tab);
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `worst-${variant.name}-${label}.png`) });
        const read = await tab.evaluate(() => {
          const box = (node: Element) => {
            const at = node.getBoundingClientRect();
            return {
              left: at.left,
              right: at.right,
              top: at.top,
              bottom: at.bottom,
              width: at.width,
              height: at.height,
            };
          };

          // Drawn = it has a box AND it lies inside its row's one title line (a part that does not fit wraps below it, clipped).
          const shown = (node: Element | null): boolean => {
            if (node === null || node.getClientRects().length === 0) return false;
            const line = node.closest('.fy-sbar__title');
            if (line === null) return false;
            const at = node.getBoundingClientRect();
            const within = line.getBoundingClientRect();
            return at.width > 0 && at.top >= within.top - 1 && at.bottom <= within.bottom + 1;
          };
          const parent = document.querySelector('[data-sbar-session="p"]') as Element;
          const li = parent.closest('li') as Element;
          const controls = [
            ...li.querySelectorAll(
              ':scope > [data-sbar-branch-toggle], :scope > [data-sbar-pin], :scope > [data-sbar-more]',
            ),
            ...li.querySelectorAll(':scope > .fy-sbar__line > button'),
          ].map(box);
          const marks = [
            ...parent.querySelectorAll('.fy-sbar__title > *:not(.fy-sbar__marks), .fy-sbar__marks .fy-panel > *'),
          ]
            .filter(shown)
            .map(box);
          const quota = parent.querySelector('[data-quota-mark]');
          return {
            link: box(parent),
            children: ['c1', 'c2', 'c3'].map(id =>
              box(document.querySelector(`[data-sbar-session="${id}"]`) as Element),
            ),
            controls,
            marks,
            quotaShown: shown(quota),
            dirShown: shown(parent.querySelector('[data-sbar-dir]')),
            name: box(parent.querySelector('.fy-sbar__name') as Element),
            askShown: shown(parent.querySelector('[data-sbar-ask]')),
            askWidth: ((node: Element | null) => (node === null ? 0 : box(node).width))(
              parent.querySelector('[data-sbar-ask]'),
            ),
          };
        });
        if (!asserting) return;
        const overlaps = (a: { left: number; right: number; top: number; bottom: number }, b: typeof a): boolean =>
          a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
        expect(read.controls.length, 'the chevron, the pin and ⋯ are drawn').toBe(3);
        for (const control of read.controls) {
          // (1) on the parent's OWN line, never over a sub-ferret's row
          expect(control.top, 'a control starts inside the parent’s line').toBeGreaterThanOrEqual(read.link.top - 0.5);
          expect(control.bottom, 'a control ends inside the parent’s line').toBeLessThanOrEqual(read.link.bottom + 0.5);
          for (const child of read.children)
            expect(overlaps(control, child), 'a control covers a sub-ferret row').toBe(false);
          // (2) nothing the title line draws (count, question, outdated, quota) sits under a control
          for (const mark of read.marks)
            expect(overlaps(control, mark), `a mark sits under a control ${JSON.stringify({ control, mark })}`).toBe(
              false,
            );
        }
        // (3) the title stays readable; the quota gives way before it does
        expect(read.name.width, 'the title keeps room for about eight letters').toBeGreaterThanOrEqual(56);
        // "Needs you" is never hidden: the question icon is drawn at every width; the folder and the usage give way first.
        expect(read.askShown, 'the question icon is drawn').toBe(true);
        // PRIORITY: title > question > browser mark > usage chip > folder. A part is hidden only when it does not fit, so once
        // one is hidden every part below it is hidden too.
        const order = [read.askShown, read.quotaShown, read.dirShown];
        const firstHidden = order.indexOf(false);
        if (firstHidden >= 0) expect(order.slice(firstHidden), 'lower priorities give way first').not.toContain(true);
        // A desktop drawer has the room for a high usage chip; a 320px phone may hide it.
        if (!variant.phone) expect(read.quotaShown, 'a desktop row shows its ≥50% usage chip').toBe(true);
      } finally {
        await context.close();
      }
    });
  }
});

// WHAT FITS (review of 4017): each part hides only when IT does not fit in what the parts before it left, never at a fixed width.
describe('what fits on the title line', () => {
  const FITS = [
    { name: '1280-280', width: 1_280, height: 800, drawer: '280px' },
    { name: '1280-365', width: 1_280, height: 800, drawer: '365px' },
  ] as const;
  for (const variant of FITS) {
    it.concurrent(`${variant.name}: a short worktree name shows in a default drawer; a long one never pushes the chip under a control`, async () => {
      const context = await browser.newContext({ viewport: { width: variant.width, height: variant.height } });
      try {
        const tab = await context.newPage();
        tab.setDefaultTimeout(8_000);
        await tab.goto(`${server?.url.origin ?? ''}/?theme=studio-light&extra=1&width=${variant.drawer}`);
        await tab.waitForSelector('[data-sbar-session="f-7"]');
        await tab.hover('[data-sbar-session="f-7"]');
        await settled(tab);
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `fits-${variant.name}-${label}.png`) });
        const read = await tab.evaluate(() => {
          const box = (node: Element) => node.getBoundingClientRect();
          const shown = (node: Element | null): boolean => {
            if (node === null || node.getClientRects().length === 0) return false;
            const line = node.closest('.fy-sbar__title') as Element;
            const at = box(node);
            const within = box(line);
            return at.width > 0 && at.top >= within.top - 1 && at.bottom <= within.bottom + 1;
          };
          const row = (id: string) => document.querySelector(`[data-sbar-session="${id}"]`) as Element;
          const controls = (id: string) =>
            [...(row(id).closest('li') as Element).querySelectorAll(':scope > .fy-sbar__line > button')].map(box);
          const over = (id: string) => {
            const parts = [
              ...row(id).querySelectorAll('.fy-sbar__title > *:not(.fy-sbar__marks), .fy-sbar__marks .fy-panel > *'),
            ].filter(shown);
            return parts.some(part =>
              controls(id).some(
                control =>
                  box(part).left < control.right - 0.5 &&
                  control.left < box(part).right - 0.5 &&
                  box(part).top < control.bottom - 0.5 &&
                  control.top < box(part).bottom - 0.5,
              ),
            );
          };
          const dir = (id: string) => row(id).querySelector('[data-sbar-dir]');
          return {
            shortDirShown: shown(dir('f-6')),
            shortDirText: dir('f-6')?.textContent ?? null,
            longChipShown: shown(row('f-7').querySelector('[data-quota-mark]')),
            longDirShown: shown(dir('f-7')),
            longOver: over('f-7'),
            shortOver: over('f-6'),
            browserName: row('f-6').querySelector('[data-browser-opened-mark]')?.getAttribute('aria-label') ?? null,
            browserTitle: row('f-6').querySelector('[data-browser-opened-mark]')?.getAttribute('title') ?? null,
            browserShown: shown(row('f-6').querySelector('[data-browser-opened-mark]')),
            browserWidth: row('f-6').querySelector('[data-browser-opened-mark]')?.getBoundingClientRect().width ?? 0,
          };
        });
        if (!asserting) return;
        expect(read.shortDirShown, 'a short worktree name is visible in the default drawer').toBe(true);
        expect(read.shortDirText).toBe('queue-tab');
        expect(read.longChipShown, 'the ≥50% chip is visible (the folder gives way first)').toBe(true);
        expect(read.longOver, 'nothing is under a control').toBe(false);
        expect(read.shortOver, 'nothing is under a control').toBe(false);
        // The browser-page mark is a compact dot in a row, and keeps its accessible name and tooltip.
        expect(read.browserName).toBe('The agent opened a browser page');
        expect(read.browserTitle).toBe('The agent opened a browser page');
        expect(read.browserShown, 'the browser mark outranks the usage chip and the folder, so it fits here').toBe(
          true,
        );
        expect(read.browserWidth, 'a dot, not the words "Browser page"').toBeLessThanOrEqual(12);
        if (variant.drawer === '280px')
          expect(read.longDirShown, 'the long folder name does not fit and is hidden').toBe(false);
      } finally {
        await context.close();
      }
    });
  }
});

// THE TIGHT EDGES (round 3 review, boaz): the head (title, count, question) never splits, a clipped part is never a focusable
// control, Browser outranks Usage on one row, and a count past 99 never overlaps the chip.
describe('the tight edges of the title line', () => {
  const HEADS = [
    {
      name: 'accessible-320-phone',
      style: 'accessible',
      width: 320,
      height: 800,
      drawer: 'min(320px, 86vw)',
      phone: true,
    },
    { name: 'accessible-220-desktop', style: 'accessible', width: 1_280, height: 800, drawer: '220px', phone: false },
    { name: 'studio-220-desktop', style: 'studio', width: 1_280, height: 800, drawer: '220px', phone: false },
  ] as const;
  for (const variant of HEADS) {
    it.concurrent(`${variant.name}: the title, its count and the question stay on line one; the title shrinks first`, async () => {
      const context = await browser.newContext({
        viewport: { width: variant.width, height: variant.height },
        deviceScaleFactor: variant.phone ? 2 : 1,
        hasTouch: variant.phone,
        isMobile: variant.phone,
      });
      try {
        const tab = await context.newPage();
        tab.setDefaultTimeout(8_000);
        await tab.goto(
          `${server?.url.origin ?? ''}/?theme=studio-light&style=${variant.style}&tight=1&width=${variant.drawer}`,
        );
        await tab.waitForSelector('[data-sbar-session="t-1"]');
        await settled(tab);
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `tight-${variant.name}-${label}.png`) });
        const read = await tab.evaluate(() => {
          const box = (node: Element) => node.getBoundingClientRect();
          const row = document.querySelector('[data-sbar-session="t-1"]') as Element;
          const line = box(row.querySelector('.fy-sbar__title') as Element);
          const at = (selector: string) => {
            const node = row.querySelector(selector);
            return node === null ? null : box(node);
          };
          const name = at('.fy-sbar__name');
          const unread = at('[data-sbar-unread]');
          const ask = at('[data-sbar-ask]');
          const inLine = (rect: DOMRect | null): boolean =>
            rect !== null && rect.width > 0 && rect.top >= line.top - 1 && rect.bottom <= line.bottom + 1;
          return {
            nameInLine: inLine(name),
            unreadInLine: inLine(unread),
            askInLine: inLine(ask),
            nameWidth: name?.width ?? 0,
            nameRight: name?.right ?? 0,
            unreadLeft: unread?.left ?? 0,
            askLeft: ask?.left ?? 0,
            lineRight: line.right,
            askRight: ask?.right ?? 0,
          };
        });
        if (!asserting) return;
        expect(read.nameInLine, 'the title is on line one').toBe(true);
        // The count is the part that gives way when the title would fall under its minimum (Accessible at 220px); otherwise it is on line one.
        if (variant.style !== 'accessible') expect(read.unreadInLine, 'the count is on line one').toBe(true);
        else expect(read.nameWidth, 'the count yields so the title keeps its minimum').toBeGreaterThanOrEqual(56);
        expect(read.askInLine, 'the question is on line one, not wrapped below the title').toBe(true);
        if (read.unreadInLine)
          expect(read.nameRight, 'the title ends before the count').toBeLessThanOrEqual(read.unreadLeft + 0.5);
        expect(read.askRight, 'the question is inside the line').toBeLessThanOrEqual(read.lineRight + 0.5);
      } finally {
        await context.close();
      }
    });
  }

  const TWO = [
    { name: '1280-365', drawer: '365px' },
    { name: '1280-280', drawer: '280px' },
  ] as const;
  for (const variant of TWO) {
    it.concurrent(`${variant.name}: Browser outranks Usage on one tight row, and Relocate's mark is text, never a clipped link`, async () => {
      const context = await browser.newContext({ viewport: { width: 1_280, height: 800 } });
      try {
        const tab = await context.newPage();
        tab.setDefaultTimeout(8_000);
        await tab.goto(`${server?.url.origin ?? ''}/?theme=studio-light&tight=1&width=${variant.drawer}`);
        await tab.waitForSelector('[data-sbar-session="t-2"]');
        await tab.hover('[data-sbar-session="t-2"]');
        await settled(tab);
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `tight-marks-${variant.name}-${label}.png`) });
        const read = await tab.evaluate(() => {
          const row = document.querySelector('[data-sbar-session="t-2"]') as Element;
          const line = (row.querySelector('.fy-sbar__title') as Element).getBoundingClientRect();
          const shown = (node: Element | null): boolean => {
            if (node === null) return false;
            const at = node.getBoundingClientRect();
            return at.width > 0 && at.top >= line.top - 1 && at.bottom <= line.bottom + 1;
          };
          const browserMark = row.querySelector('[data-browser-opened-mark]');
          const chip = row.querySelector('[data-quota-mark]');
          const order = (node: Element | null): number =>
            node === null
              ? Number.NaN
              : Number(getComputedStyle(node.parentElement?.classList.contains('fy-panel') ? node : node).order);
          const moved = document.querySelector('[data-sbar-session="t-3"]') as Element;
          return {
            browserShown: shown(browserMark),
            chipShown: shown(chip),
            browserOrder: order(browserMark),
            chipOrder: order(chip),
            movedLinks: moved.querySelectorAll('a[data-moved-to], [data-moved-to] a').length,
            movedIsText: moved.querySelector('[data-moved-to]')?.tagName === 'SPAN',
          };
        });
        if (!asserting) return;
        expect(read.browserOrder, 'Browser has its own, earlier order than the usage chip').toBeLessThan(
          read.chipOrder,
        );
        if (read.chipShown)
          expect(read.browserShown, 'the lower part never shows when a higher one is hidden').toBe(true);
        if (variant.drawer === '365px') {
          expect(read.browserShown, 'both marks fit on one 365px row: browser').toBe(true);
          expect(read.chipShown, 'both marks fit on one 365px row: the 88% chip').toBe(true);
        }
        if (variant.drawer === '280px')
          expect(read.browserShown, 'the browser mark fits in the default drawer').toBe(true);
        expect(read.movedLinks, 'a row never holds a link that a clip could hide').toBe(0);
        expect(read.movedIsText).toBe(true);
      } finally {
        await context.close();
      }
    });
  }

  it.concurrent('1280-280: a count past 99 reads "99+" and the chevron sits clear of the chip and the title', async () => {
    const context = await browser.newContext({ viewport: { width: 1_280, height: 800 } });
    try {
      const tab = await context.newPage();
      tab.setDefaultTimeout(8_000);
      await tab.goto(`${server?.url.origin ?? ''}/?theme=studio-light&worst=1&kids=100&width=280px`);
      await tab.waitForSelector('[data-sbar-session="p"]');
      await tab.hover('[data-sbar-session="p"]');
      await settled(tab);
      if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `tight-chevron-100-${label}.png`) });
      const read = await tab.evaluate(() => {
        const row = document.querySelector('[data-sbar-session="p"]') as Element;
        const li = row.closest('li') as Element;
        const chevron = li.querySelector(':scope > .fy-sbar__line > [data-sbar-branch-toggle]') as Element;
        const chevronBox = chevron.getBoundingClientRect();
        const rights = [...row.querySelectorAll('.fy-sbar__title > *, .fy-sbar__marks .fy-panel > *')]
          .filter(node => node.getBoundingClientRect().width > 0)
          .map(node => node.getBoundingClientRect())
          .filter(rect => {
            const line = (row.querySelector('.fy-sbar__title') as Element).getBoundingClientRect();
            return rect.top >= line.top - 1 && rect.bottom <= line.bottom + 1;
          });
        return {
          text: chevron.textContent?.trim() ?? '',
          label: chevron.getAttribute('aria-label') ?? '',
          chevronLeft: chevronBox.left,
          partsRight: Math.max(...rights.map(rect => rect.right)),
        };
      });
      if (!asserting) return;
      expect(read.text).toBe('99+');
      expect(read.label, 'the full count is in the accessible name').toContain('100 sub-ferrets');
      expect(read.partsRight, 'nothing on the title line reaches under the chevron').toBeLessThanOrEqual(
        read.chevronLeft + 0.5,
      );
    } finally {
      await context.close();
    }
  });
});

// ROUND 5 (visual judge): the filter tabs breathe in a narrow big-type drawer, the ⋯ count never covers the dots, and "moved" survives as an
// icon where its words hide.
describe('the head of the list and the moved mark', () => {
  const NARROW = [
    { name: 'accessible-220', style: 'accessible', drawer: '220px' },
    { name: 'studio-280', style: 'studio', drawer: '280px' },
  ] as const;
  for (const variant of NARROW) {
    it.concurrent(`${variant.name}: the Mine / All / Agents tabs never run together; the ⋯ count sits above the dots (101 reads 99+)`, async () => {
      const context = await browser.newContext({ viewport: { width: 1_280, height: 800 } });
      try {
        const tab = await context.newPage();
        tab.setDefaultTimeout(8_000);
        await tab.goto(
          `${server?.url.origin ?? ''}/?theme=studio-light&style=${variant.style}&worst=1&kids=100&width=${variant.drawer}`,
        );
        await tab.waitForSelector('[data-sbar-options]');
        await settled(tab);
        const read = await tab.evaluate(() => {
          const segs = [...document.querySelectorAll('.fy-sbar__seg')].map(node => {
            const box = node.getBoundingClientRect();
            return { left: box.left, right: box.right, clipped: node.scrollWidth > node.clientWidth + 1 };
          });
          const badge = document.querySelector('[data-sbar-options-badge]')?.getBoundingClientRect();
          const dots = document.querySelector('[data-sbar-options] svg')?.getBoundingClientRect();
          return {
            segs,
            badgeText: document.querySelector('[data-sbar-options-badge]')?.textContent ?? '',
            badgeBottom: badge?.bottom ?? 0,
            dotsMidY: dots === undefined ? 0 : dots.top + dots.height / 2,
            dotsTop: dots?.top ?? 0,
            dotsBottom: dots?.bottom ?? 0,
            badgeInside: badge === undefined ? false : badge.left >= 0 && badge.right <= 1_280,
          };
        });
        if (!asserting) return;
        expect(read.segs.length).toBe(3);
        for (const seg of read.segs) expect(seg.clipped, 'a tab’s label is never clipped').toBe(false);
        for (let at = 1; at < read.segs.length; at += 1)
          expect((read.segs[at]?.left ?? 0) >= (read.segs[at - 1]?.right ?? 0) - 0.5, 'tabs do not overlap').toBe(true);
        expect(read.badgeText).toBe('99+');
        // The dots are the glyph's middle band; the badge is above it.
        expect(read.badgeBottom, 'the count never covers the dots').toBeLessThanOrEqual(read.dotsMidY - 1);
      } finally {
        await context.close();
      }
    });
  }

  it.concurrent('studio-280 (the default drawer): a moved ferret keeps an icon named "Moved to …" where the words hide', async () => {
    const context = await browser.newContext({ viewport: { width: 1_280, height: 800 } });
    try {
      const tab = await context.newPage();
      tab.setDefaultTimeout(8_000);
      await tab.goto(`${server?.url.origin ?? ''}/?theme=studio-light&tight=1&width=280px`);
      await tab.waitForSelector('[data-sbar-session="t-3"]');
      await settled(tab);
      const read = await tab.evaluate(() => {
        const row = document.querySelector('[data-sbar-session="t-3"]') as Element;
        const line = (row.querySelector('.fy-sbar__title') as Element).getBoundingClientRect();
        const icon = row.querySelector('[data-moved-to]')?.getBoundingClientRect();
        return {
          iconShown: icon !== undefined && icon.width > 0 && icon.top >= line.top - 1 && icon.bottom <= line.bottom + 1,
          name: row.querySelector('[data-moved-to]')?.getAttribute('aria-label') ?? '',
        };
      });
      if (!asserting) return;
      expect(read.iconShown, 'the moved icon is on the line').toBe(true);
      expect(read.name).toContain('Moved to');
    } finally {
      await context.close();
    }
  });

  // Dark shots for the review (nothing asserted: the light cases above hold the numbers).
  const DARK = [
    { name: 'accessible-220', query: 'style=accessible&tight=1&width=220px' },
    { name: 'tight-280', query: 'tight=1&width=280px' },
    { name: 'worst-280', query: 'worst=1&width=280px' },
    { name: 'chevron-100', query: 'worst=1&kids=100&width=280px' },
    { name: 'accessible-220-head', query: 'style=accessible&worst=1&kids=100&width=220px' },
  ] as const;
  for (const shot of DARK) {
    it.concurrent(`dark shot ${shot.name}`, async () => {
      if (shotsDir === '') return;
      const context = await browser.newContext({ viewport: { width: 1_280, height: 800 }, colorScheme: 'dark' });
      try {
        const tab = await context.newPage();
        tab.setDefaultTimeout(8_000);
        await tab.goto(`${server?.url.origin ?? ''}/?theme=studio-dark&${shot.query}`);
        await tab.waitForSelector('[data-sbar-options]');
        await settled(tab);
        await tab.screenshot({ path: join(shotsDir, `dark-${shot.name}-${label}.png`) });
      } finally {
        await context.close();
      }
    });
  }
});

// The title minimum wins over the NUMBER marks (judge, round 5): at Accessible 220 the pinned parent keeps about eight letters of its title;
// the count and the chevron's number go first, the question and the chevron stay.
describe('the title minimum wins over the numbers', () => {
  const CASES = [
    { name: 'accessible-220', style: 'accessible', drawer: '220px' },
    { name: 'studio-220', style: 'studio', drawer: '220px' },
  ] as const;
  for (const variant of CASES) {
    it.concurrent(`${variant.name}: the parent's title keeps its minimum; the count and the chevron's number hide, the ? and the chevron stay`, async () => {
      const context = await browser.newContext({ viewport: { width: 1_280, height: 800 } });
      try {
        const tab = await context.newPage();
        tab.setDefaultTimeout(8_000);
        await tab.goto(
          `${server?.url.origin ?? ''}/?theme=studio-light&style=${variant.style}&worst=1&kids=100&width=${variant.drawer}`,
        );
        await tab.waitForSelector('[data-sbar-session="p"]');
        await tab.hover('[data-sbar-session="p"]');
        await settled(tab);
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `minimum-${variant.name}-${label}.png`) });
        const read = await tab.evaluate(() => {
          const row = document.querySelector('[data-sbar-session="p"]') as Element;
          const line = (row.querySelector('.fy-sbar__title') as Element).getBoundingClientRect();
          const inLine = (node: Element | null): boolean => {
            if (node === null) return false;
            const at = node.getBoundingClientRect();
            return at.width > 0 && at.top >= line.top - 1 && at.bottom <= line.bottom + 1;
          };
          const name = row.querySelector('.fy-sbar__name') as HTMLElement;
          const chevron = (row.closest('li') as Element).querySelector(
            ':scope > .fy-sbar__line > [data-sbar-branch-toggle]',
          ) as Element;
          const number = chevron.querySelector('span');
          return {
            nameWidth: name.getBoundingClientRect().width,
            fontSize: Number.parseFloat(getComputedStyle(name).fontSize),
            askShown: inLine(row.querySelector('[data-sbar-ask]')),
            countShown: inLine(row.querySelector('[data-sbar-unread]')),
            chevronShown: chevron.getBoundingClientRect().width > 0,
            chevronNumberShown: number !== null && number.getBoundingClientRect().width > 0,
          };
        });
        if (!asserting) return;
        expect(read.nameWidth, 'the title keeps about eight letters').toBeGreaterThanOrEqual(read.fontSize * 4.5);
        expect(read.askShown, 'the question stays').toBe(true);
        expect(read.chevronShown, 'the chevron stays').toBe(true);
        if (variant.style === 'accessible') {
          expect(read.countShown, 'the count gives way before the title goes under its minimum').toBe(false);
          expect(read.chevronNumberShown, 'the chevron’s number gives way too').toBe(false);
        }
      } finally {
        await context.close();
      }
    });
  }
});

// ROUND 7 (code review leila): the chevron's slot is sized from what it renders, in the theme's own type; and a touch control is the 44px floor
// in WIDTH as well as height, each reserved in the row so the three targets stay separate.
describe('the controls are as wide as they render', () => {
  const COUNTS = [
    { name: 'accessible-320-99', style: 'accessible', kids: 99 },
    { name: 'accessible-320-100', style: 'accessible', kids: 100 },
    { name: 'studio-320-100', style: 'studio', kids: 100 },
  ] as const;
  for (const variant of COUNTS) {
    it.concurrent(`${variant.name}: the chevron with its number is inside its slot, clear of the pin and the title`, async () => {
      const context = await browser.newContext({ viewport: { width: 1_280, height: 800 } });
      try {
        const tab = await context.newPage();
        tab.setDefaultTimeout(8_000);
        await tab.goto(
          `${server?.url.origin ?? ''}/?theme=studio-light&style=${variant.style}&worst=1&kids=${variant.kids}&width=320px`,
        );
        await tab.waitForSelector('[data-sbar-session="p"]');
        await tab.hover('[data-sbar-session="p"]');
        await settled(tab);
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `slot-${variant.name}-${label}.png`) });
        const read = await tab.evaluate(() => {
          const row = document.querySelector('[data-sbar-session="p"]') as Element;
          const li = row.closest('li') as Element;
          const control = (selector: string) =>
            li.querySelector(`:scope > .fy-sbar__line > ${selector}`) as HTMLElement;
          const chevron = control('[data-sbar-branch-toggle]');
          const pin = control('[data-sbar-pin]');
          const title = (row.querySelector('.fy-sbar__title') as Element).getBoundingClientRect();
          const number = chevron.querySelector('span');
          const parts = [...row.querySelectorAll('.fy-sbar__title > *')]
            .map(node => node.getBoundingClientRect())
            .filter(rect => rect.width > 0 && rect.top >= title.top - 1 && rect.bottom <= title.bottom + 1);
          return {
            chevronLeft: chevron.getBoundingClientRect().left,
            chevronRight: chevron.getBoundingClientRect().right,
            pinLeft: pin.getBoundingClientRect().left,
            clipped: chevron.scrollWidth > chevron.clientWidth + 0.5,
            numberShown: number !== null && number.getBoundingClientRect().width > 0,
            numberText: number?.textContent ?? '',
            partsRight: Math.max(...parts.map(rect => rect.right)),
          };
        });
        if (!asserting) return;
        expect(read.numberShown, 'a 320px row shows the number').toBe(true);
        expect(read.numberText).toBe(variant.kids > 99 ? '99+' : String(variant.kids));
        expect(read.clipped, 'the icon and the number fit inside the chevron').toBe(false);
        expect(read.chevronRight, 'the chevron ends before the pin').toBeLessThanOrEqual(read.pinLeft + 0.5);
        expect(read.partsRight, 'nothing on the title line reaches the chevron').toBeLessThanOrEqual(
          read.chevronLeft + 0.5,
        );
      } finally {
        await context.close();
      }
    });
  }

  for (const style of ['studio', 'accessible'] as const) {
    it.concurrent(`touch 320 ${style}: the chevron, the pin and ⋯ are 44px each way and never overlap; the title keeps its minimum`, async () => {
      const context = await browser.newContext({
        viewport: { width: 320, height: 800 },
        deviceScaleFactor: 2,
        hasTouch: true,
        isMobile: true,
      });
      try {
        const tab = await context.newPage();
        tab.setDefaultTimeout(8_000);
        await tab.goto(`${server?.url.origin ?? ''}/?theme=studio-light&style=${style}&worst=1&kids=100`);
        await tab.waitForSelector('[data-sbar-session="p"]');
        await settled(tab);
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `touch-${style}-320-${label}.png`) });
        const read = await tab.evaluate(() => {
          const row = document.querySelector('[data-sbar-session="p"]') as Element;
          const li = row.closest('li') as Element;
          const boxes = ['[data-sbar-branch-toggle]', '[data-sbar-pin]', '[data-sbar-more]'].map(selector => {
            const at = (li.querySelector(`:scope > .fy-sbar__line > ${selector}`) as Element).getBoundingClientRect();
            return { left: at.left, right: at.right, width: at.width, height: at.height };
          });
          const name = (row.querySelector('.fy-sbar__name') as HTMLElement).getBoundingClientRect();
          const title = (row.querySelector('.fy-sbar__title') as Element).getBoundingClientRect();
          return {
            boxes,
            nameWidth: name.width,
            titleRight: title.right,
            firstControlLeft: Math.min(...boxes.map(box => box.left)),
            askShown: (row.querySelector('[data-sbar-ask]')?.getBoundingClientRect().width ?? 0) > 0,
          };
        });
        if (!asserting) return;
        for (const box of read.boxes) {
          expect(box.width, 'a touch target is 44px wide').toBeGreaterThanOrEqual(43.5);
          expect(box.height, 'a touch target is 44px tall').toBeGreaterThanOrEqual(43.5);
        }
        const [chevron, pin, more] = read.boxes;
        expect(chevron?.right ?? 0, 'chevron and pin do not touch').toBeLessThanOrEqual((pin?.left ?? 0) + 0.5);
        expect(pin?.right ?? 0, 'pin and ⋯ do not touch').toBeLessThanOrEqual((more?.left ?? 0) + 0.5);
        expect(read.titleRight, 'the title line ends before the first control').toBeLessThanOrEqual(
          read.firstControlLeft + 0.5,
        );
        expect(read.askShown, 'the question stays').toBe(true);
        expect(read.nameWidth, 'the title keeps about five letters at the least').toBeGreaterThanOrEqual(40);
      } finally {
        await context.close();
      }
    });
  }
});

// LAST ROUND (jacquez): hiding the filter counts keeps each count in the button's accessible name, and the counts give way by the room
// the strip has: with 3-digit counts at 270px no label runs past its button.
describe('the filter strip', () => {
  const STRIPS = [
    { name: 'accessible-220', style: 'accessible', drawer: '220px', kids: 3 },
    { name: 'accessible-270-3-digits', style: 'accessible', drawer: '270px', kids: 100 },
    { name: 'studio-270-3-digits', style: 'studio', drawer: '270px', kids: 100 },
    { name: 'studio-280-3-digits', style: 'studio', drawer: '280px', kids: 100 },
    { name: 'studio-220-3-digits', style: 'studio', drawer: '220px', kids: 100 },
  ] as const;
  for (const strip of STRIPS) {
    it.concurrent(`${strip.name}: every count is in its button's name; no label runs past its button; the tabs never overlap`, async () => {
      const context = await browser.newContext({ viewport: { width: 1_280, height: 800 } });
      try {
        const tab = await context.newPage();
        tab.setDefaultTimeout(8_000);
        await tab.goto(
          `${server?.url.origin ?? ''}/?theme=studio-light&style=${strip.style}&worst=1&kids=${strip.kids}&width=${strip.drawer}`,
        );
        await tab.waitForSelector('[data-sbar-filter]');
        await settled(tab);
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `strip-${strip.name}-${label}.png`) });
        const read = await tab.evaluate(() => {
          const buttons = [...document.querySelectorAll<HTMLElement>('[data-sbar-filter]')];
          return buttons.map(button => {
            const box = button.getBoundingClientRect();
            const label = button.querySelector('span') as HTMLElement;
            const text = document.createRange();
            text.selectNodeContents(label);
            const words = text.getBoundingClientRect();
            return {
              mode: button.getAttribute('data-sbar-filter'),
              name: button.getAttribute('aria-label'),
              left: box.left,
              right: box.right,
              wordsRight: words.right,
              wordsLeft: words.left,
              count: button.querySelector('.fy-sbar__count')?.getBoundingClientRect().width ?? 0,
              countRight: button.querySelector('.fy-sbar__count')?.getBoundingClientRect().right ?? 0,
              clipped: button.scrollWidth > button.clientWidth + 0.5,
            };
          });
        });
        if (!asserting) return;
        const expected = strip.kids + 1;
        expect(read.map(entry => entry.name)).toEqual([`Mine, ${expected}`, `All, ${expected}`, 'Agents, 0']);
        for (const entry of read) {
          expect(entry.clipped, `${entry.mode}: the button's content fits`).toBe(false);
          expect(entry.wordsLeft, `${entry.mode}: the label starts inside its button`).toBeGreaterThanOrEqual(
            entry.left - 0.5,
          );
          expect(entry.wordsRight, `${entry.mode}: the label ends inside its button`).toBeLessThanOrEqual(
            entry.right + 0.5,
          );
          if (entry.count > 0)
            expect(entry.countRight, `${entry.mode}: a shown count ends inside its button`).toBeLessThanOrEqual(
              entry.right + 0.5,
            );
        }
        for (let at = 1; at < read.length; at += 1)
          expect(read[at]?.left ?? 0, 'tabs do not overlap').toBeGreaterThanOrEqual((read[at - 1]?.right ?? 0) - 0.5);
      } finally {
        await context.close();
      }
    });
  }
});
