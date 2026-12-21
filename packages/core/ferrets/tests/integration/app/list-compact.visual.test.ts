/**
 * THE FERRET LIST IS COMPACT, in a real browser over fake data (`fixtures/compact-list-scene.tsx`) at 390 and 1280, light and
 * dark. The owner: "vertical usage of a lot of these are too much". Each row is ONE line (the status dot, the title, then
 * its marks); a folder suffix is drawn only for a ferret that runs somewhere else than its group; usage is a chip only from
 * 50%; and the ⋯ button's count badge lies fully inside the panel (it was clipped by the panel's edge).
 *
 * Set `FY_COMPACT_LIST_SHOTS_DIR` to keep `<viewport>-<scheme>-<label>.png` (`FY_COMPACT_LIST_LABEL`, default `after`).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneBuilder, sharedChromium } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_COMPACT_LIST_SHOTS_DIR ?? '';
const label = process.env.FY_COMPACT_LIST_LABEL ?? 'after';
/** `before` runs this file against the old list to take its screenshots; the compact assertions are for `after` only. */
const asserting = label === 'after';

type Browser = Awaited<ReturnType<typeof sharedChromium>>;

const VARIANTS = [
  { name: '390-light', width: 390, height: 844, phone: true, scheme: 'light' },
  { name: '390-dark', width: 390, height: 844, phone: true, scheme: 'dark' },
  { name: '1280-light', width: 1_280, height: 800, phone: false, scheme: 'light' },
  { name: '1280-dark', width: 1_280, height: 800, phone: false, scheme: 'dark' },
] as const;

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
    it(`${variant.name}: one line per ferret, a suffix only for the worktree, a chip only when high, the badge inside`, async () => {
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
        await tab.waitForTimeout(200);
        if (shotsDir !== '') await tab.screenshot({ path: join(shotsDir, `${variant.name}-${label}.png`) });
        const read = await tab.evaluate(() => {
          const box = (node: Element) => {
            const at = node.getBoundingClientRect();
            return { left: at.left, right: at.right, top: at.top, bottom: at.bottom, height: at.height };
          };
          const drawer = box(document.querySelector('[data-drawer-box]') as Element);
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
              .filter(node => node.getClientRects().length > 0)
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
const WORST = [
  { name: '320-light', width: 320, height: 700, phone: true, scheme: 'light', drawer: '' },
  { name: '320-dark', width: 320, height: 700, phone: true, scheme: 'dark', drawer: '' },
  { name: '1280-light', width: 1_280, height: 800, phone: false, scheme: 'light', drawer: '&width=280px' },
] as const;

describe('the worst row', () => {
  for (const variant of WORST) {
    it(`${variant.name}: the controls stay on their own line, nothing overlaps them, the title keeps room`, async () => {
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
        await tab.waitForTimeout(200);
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
          const parent = document.querySelector('[data-sbar-session="p"]') as Element;
          const li = parent.closest('li') as Element;
          const controls = [
            ...li.querySelectorAll(
              ':scope > [data-sbar-branch-toggle], :scope > [data-sbar-pin], :scope > [data-sbar-more]',
            ),
            ...li.querySelectorAll(':scope > .fy-sbar__line > button'),
          ].map(box);
          const marks = [...parent.querySelectorAll('.fy-sbar__title > *:not(.fy-sbar__name)')]
            .filter(node => getComputedStyle(node).display !== 'none' && box(node).width > 0)
            .map(box);
          const quota = parent.querySelector('[data-quota-mark]');
          return {
            link: box(parent),
            children: ['c1', 'c2', 'c3'].map(id =>
              box(document.querySelector(`[data-sbar-session="${id}"]`) as Element),
            ),
            controls,
            marks,
            quotaShown:
              quota !== null &&
              getComputedStyle(quota.parentElement as Element).display !== 'none' &&
              box(quota).width > 0,
            name: box(parent.querySelector('.fy-sbar__name') as Element),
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
        expect(read.name.width, 'the title keeps a readable width').toBeGreaterThanOrEqual(50);
      } finally {
        await context.close();
      }
    });
  }
});
