/**
 * THE FERRETS PLUGIN'S POLISH (B3 rows L291e, L281c, E36), in a real browser over the REAL app and its REAL ferret list
 * (`fixtures/mobile-scene.tsx`: every shipped plugin's own app half), on a fake machine only (no daemon, no network).
 *
 *  - "+ New ferret" fills the list's footer (a finger's height on touch) (owner, 10 Dec 2026: a small button floating in a narrow column looked unfinished);
 *  - a ferret's name in the list is small and plain, like a list row (the owner: "the name is too big"), the open row at most medium weight;
 *  - the open Mine | All | Agents filter shows ONE selected cue (the shared neutral fill, ordinary text), and the keyboard's
 *    ring is kept for the keyboard;
 *  - Info › Project names the project the machine registered, never its id.
 *
 * Set `FY_B3_SHOTS_DIR` to keep `<viewport>-<mode>-<name>.png`.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { sceneServerCommand, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(90_000);

const shotsDir = process.env.FY_B3_SHOTS_DIR ?? '';
const appScene = new URL('./fixtures/mobile-scene.tsx', import.meta.url).pathname;
/** The page the drawer cases open: Projects (the drawer is the same on every page, and this one needs no Board). */
const DRAWER_PAGE = '/d/ws/projects?theme=studio-light';

let browser: Browser;
let server: { kill: () => void } | undefined;
let origin = '';

beforeAll(async () => {
  browser = await sharedChromium();
  const child = Bun.spawn(sceneServerCommand(appScene), { stderr: 'inherit', stdout: 'pipe' });
  server = child;
  const reader = (child.stdout as ReadableStream<Uint8Array>).getReader();
  const first = await reader.read();
  origin = (JSON.parse(new TextDecoder().decode(first.value).trim().split('\n')[0] as string) as { origin: string })
    .origin;
  // The scene server is Vite's dev server: it transforms the app's module graph on the FIRST page load (~15 s idle, far more
  // under a loaded runner), so that cost is paid here, inside this hook's own budget, and never by whichever case runs first.
  const warm = await browser.newContext({ viewport: { width: 1_440, height: 900 } });
  try {
    const page = await warm.newPage();
    await page.goto(`${origin}${DRAWER_PAGE}`, { timeout: 180_000 });
    await page.waitForSelector('.fy-drawer [data-ferret-new]', { timeout: 180_000 });
  } finally {
    await warm.close();
  }
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 400_000);

afterAll(() => server?.kill());

const VIEWPORTS = [
  { name: '1440', width: 1_440, height: 900, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;

describe('the drawer’s ferret list', () => {
  for (const viewport of VIEWPORTS)
    for (const mode of ['light', 'dark'] as const)
      it(`${viewport.name} ${mode}: + New ferret fills the footer at a finger's height, and the selected filter has one cue`, async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          colorScheme: mode,
          deviceScaleFactor: viewport.phone ? 2 : 1,
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
        });
        const tab = await context.newPage();
        tab.setDefaultTimeout(30_000);
        try {
          await tab.goto(`${origin}${DRAWER_PAGE.replace('studio-light', `studio-${mode}`)}`);
          if (viewport.phone) {
            await tab.click('button[aria-label="Menu"]');
            await tab.waitForSelector('.fy-drawer--overlay');
          }
          await tab.waitForSelector('.fy-drawer [data-ferret-new]');
          await tab.waitForSelector('.fy-drawer [data-sbar-filter][aria-pressed="true"]');
          await tab.waitForTimeout(800);
          const read = await tab.evaluate(() => {
            const colour = (property: 'color' | 'background', value: string): string => {
              const probe = document.createElement('span');
              probe.style[property] = value;
              document.body.append(probe);
              const resolved = getComputedStyle(probe)[property === 'color' ? 'color' : 'backgroundColor'];
              probe.remove();
              return resolved;
            };
            const button = document.querySelector<HTMLElement>('.fy-drawer [data-ferret-new]') as HTMLElement;
            const footer = button.parentElement as HTMLElement;
            const footerStyle = getComputedStyle(footer);
            const room =
              footer.getBoundingClientRect().width -
              Number.parseFloat(footerStyle.paddingLeft) -
              Number.parseFloat(footerStyle.paddingRight);
            const box = button.getBoundingClientRect();
            const on = getComputedStyle(
              document.querySelector('.fy-drawer [data-sbar-filter][aria-pressed="true"]') as Element,
            );
            const off = getComputedStyle(
              document.querySelector('.fy-drawer [data-sbar-filter][aria-pressed="false"]') as Element,
            );
            const rect = (selector: string): DOMRect =>
              (document.querySelector(selector) as Element).getBoundingClientRect();
            const slot = rect('.fy-drawer__list');
            const dense = {
              footGap: slot.bottom - footer.getBoundingClientRect().bottom,
              segmentHeight: rect('.fy-drawer .fy-sbar__segment').height,
              findHeight: rect('.fy-drawer [data-drawer-find]').height,
              rowInset: rect('.fy-drawer .fy-sbar__session').left - rect('.fy-drawer').left,
              // One project group: its heading, the air under it, and the step to the next group.
              groups: [...document.querySelectorAll('.fy-drawer .fy-sbar__group')].map((group, at, all) => {
                const heading = (group.querySelector('.fy-sbar__project') as Element).getBoundingClientRect();
                const row = (group.querySelector('.fy-sbar__session') as Element).getBoundingClientRect();
                const next = all[at + 1]?.getBoundingClientRect();
                return {
                  heading: heading.height,
                  underHeading: row.top - heading.bottom,
                  rowHeight: row.height,
                  toNext: next === undefined ? 0 : next.top - group.getBoundingClientRect().bottom,
                };
              }),
            };
            return {
              dense,
              room,
              width: box.width,
              height: box.height,
              fill: colour('background', 'var(--select-fill)'),
              ink: colour('color', 'var(--fg)'),
              onBackground: on.backgroundColor,
              onBorder: on.borderTopColor,
              onInk: on.color,
              onWeight: on.fontWeight,
              offWeight: off.fontWeight,
              onOutline: on.outlineStyle,
              names: [...document.querySelectorAll('.fy-drawer .fy-sbar__name')].map(node => {
                const style = getComputedStyle(node);
                const open = node.closest('[aria-current="page"]') !== null;
                return { open, size: Number.parseFloat(style.fontSize), weight: Number(style.fontWeight) };
              }),
              small: (() => {
                const probe = document.createElement('span');
                probe.style.fontSize = 'var(--text-sm)';
                document.body.append(probe);
                const size = Number.parseFloat(getComputedStyle(probe).fontSize);
                probe.remove();
                return size;
              })(),
            };
          });
          // Compact on a desktop pointer (owner, 20 Dec: the list's chrome is too tall), a finger's height under a touch one.
          expect(read.height, 'the style’s control height, a finger-sized target on touch').toBeGreaterThanOrEqual(
            viewport.phone ? 44 : 24,
          );
          // THE DENSITY PASS (owner, 19 Dec): New ferret is pinned at the foot of the list column, the filter row and Find are
          // one slim line each, and a ferret row sits close to the drawer's edge.
          expect(read.dense.footGap, 'New ferret is pinned to the bottom of the list column').toBeLessThanOrEqual(1);
          expect(read.dense.footGap, 'and is not clipped past the slot').toBeGreaterThanOrEqual(-0.5);
          expect(read.dense.segmentHeight, 'Mine / All / Agents is one slim line').toBeLessThanOrEqual(30);
          expect(read.dense.findHeight, 'Find is one slim line').toBeLessThanOrEqual(32);
          expect(read.dense.rowInset, 'a ferret row is close to the drawer edge').toBeLessThanOrEqual(8);
          expect(read.dense.groups.length, 'the list draws project groups').toBeGreaterThan(1);
          for (const group of read.dense.groups) {
            expect(group.heading, 'a group heading is one slim line').toBeLessThanOrEqual(26);
            expect(group.underHeading, 'at most 4px between a heading and its first row').toBeLessThanOrEqual(4);
            expect(
              group.rowHeight,
              'a ferret row is one slim line (24px target) on a desktop pointer and keeps the finger floor on a phone',
            ).toBeGreaterThanOrEqual(viewport.phone ? 44 : 24);
            expect(group.toNext, 'at most 8px between groups').toBeLessThanOrEqual(8);
          }
          expect(read.names.length, 'the list draws ferret names').toBeGreaterThan(0);
          for (const name of read.names) {
            expect(name.size, 'a ferret name is the small text size, not larger').toBeLessThanOrEqual(read.small + 0.5);
            expect(name.weight, 'a ferret name is not bold (the open one at most medium)').toBeLessThanOrEqual(
              name.open ? 500 : 400,
            );
          }
          expect(
            Math.abs(read.width - read.room),
            'the button fills the footer: a narrow list is not a small button in empty space',
          ).toBeLessThanOrEqual(1);
          expect(read.onBackground, 'the shared selected fill').toBe(read.fill);
          expect(read.onBorder, 'no accent edge on top of the fill').toBe('rgba(0, 0, 0, 0)');
          expect(read.onInk, 'the ordinary text colour, not an accent').toBe(read.ink);
          expect(read.onWeight, 'regular weight, like the others').toBe(read.offWeight);
          expect(read.onOutline, 'no ring until the keyboard is on it').toBe('none');
          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${mode}-drawer-list.png`) });

          // The keyboard still gets its ring on the selected filter.
          await tab.locator('.fy-drawer [data-sbar-filter][aria-pressed="true"]').focus();
          await tab.keyboard.press('Shift+Tab');
          await tab.keyboard.press('Tab');
          const ring = await tab.evaluate(() => {
            const style = getComputedStyle(document.activeElement as Element);
            return {
              onFilter: document.activeElement?.hasAttribute('data-sbar-filter') ?? false,
              style: style.outlineStyle,
              width: Number.parseFloat(style.outlineWidth),
            };
          });
          expect(ring.onFilter, 'the keyboard is on a filter').toBe(true);
          expect(ring.style, 'the keyboard ring is drawn').not.toBe('none');
          expect(ring.width).toBeGreaterThan(0);
          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${mode}-drawer-focus.png`) });
        } finally {
          await context.close();
        }
      });
});

// UNIT A review, blocker 2: the pinned footer belongs to the ferret list alone, and a SHORT drawer still reaches all of it.
const DRAWER_SIZES = [
  { name: '390x844', width: 390, height: 844, phone: true, inset: 0 },
  // A landscape phone: four places in the dock and a bottom inset leave the list almost no room.
  { name: '720x290', width: 720, height: 290, phone: true, inset: 21 },
  { name: '1280x800', width: 1_280, height: 800, phone: false, inset: 0 },
] as const;

describe('the drawer’s list slot', () => {
  const openDrawer = async (size: (typeof DRAWER_SIZES)[number]) => {
    const context = await browser.newContext({
      viewport: { width: size.width, height: size.height },
      deviceScaleFactor: size.phone ? 2 : 1,
      hasTouch: size.phone,
      isMobile: size.phone,
    });
    const tab = await context.newPage();
    tab.setDefaultTimeout(30_000);
    await tab.goto(`${origin}${DRAWER_PAGE}`);
    if (size.phone) {
      await tab.click('button[aria-label="Menu"]');
      await tab.waitForSelector('.fy-drawer--overlay');
    }
    await tab.waitForSelector('.fy-drawer [data-ferret-new]');
    await tab.evaluate(inset => document.documentElement.style.setProperty('--safe-bottom', `${inset}px`), size.inset);
    await tab.waitForTimeout(300);
    return { tab, close: () => context.close() };
  };

  for (const size of DRAWER_SIZES)
    it(`${size.name}: the whole New ferret footer and the last row are reachable, the footer inside its slot on both edges`, async () => {
      const { tab, close } = await openDrawer(size);
      try {
        const read = await tab.evaluate(() => {
          const drawer = document.querySelector('.fy-drawer') as HTMLElement;
          const slot = document.querySelector('.fy-drawer__list') as HTMLElement;
          const list = document.querySelector('.fy-drawer .fy-sbar__list') as HTMLElement;
          const footer = document.querySelector('.fy-drawer .fy-sbar__footer') as HTMLElement;
          // Reach the foot the way a person does: the drawer scrolls to its end, the list scrolls to its end.
          drawer.scrollTop = drawer.scrollHeight;
          list.scrollTop = list.scrollHeight;
          const rows = [...list.querySelectorAll('.fy-sbar__session')];
          const rect = (node: Element) => node.getBoundingClientRect();
          return {
            marker: slot.getAttribute('data-holds'),
            drawer: rect(drawer),
            slot: rect(slot),
            list: rect(list),
            footer: rect(footer),
            lastRow: rows.length === 0 ? null : rect(rows[rows.length - 1] as Element),
            drawerScrolls: drawer.scrollHeight > drawer.clientHeight + 1,
            windowHeight: window.innerHeight,
          };
        });
        expect(read.marker, 'the slot says it holds the ferret list').toBe('ferret-list');
        // Both edges: an upper bound alone would also pass a footer clipped off the slot's bottom.
        expect(read.footer.top, 'the footer starts inside its slot').toBeGreaterThanOrEqual(read.slot.top - 0.5);
        expect(read.footer.bottom, 'the footer ends inside its slot').toBeLessThanOrEqual(read.slot.bottom + 0.5);
        expect(
          read.footer.height,
          'the footer is whole (a control-height button, not a sliver)',
        ).toBeGreaterThanOrEqual(size.phone ? 44 : 24);
        // ...and inside what the person can see of the drawer once scrolled to its end.
        expect(read.footer.bottom, 'the footer is on screen').toBeLessThanOrEqual(read.drawer.bottom + 0.5);
        expect(read.footer.top, 'the footer is on screen from the top').toBeGreaterThanOrEqual(read.drawer.top - 0.5);
        expect(read.footer.bottom, 'the footer is inside the window').toBeLessThanOrEqual(read.windowHeight + 0.5);
        expect(read.lastRow, 'the list has rows').not.toBeNull();
        expect(read.lastRow?.bottom ?? 0, 'the last row ends inside the list').toBeLessThanOrEqual(
          read.list.bottom + 0.5,
        );
        expect(read.lastRow?.top ?? 0, 'the last row starts inside the list').toBeGreaterThanOrEqual(
          read.list.top - 0.5,
        );
        if (size.height <= 300) expect(read.drawerScrolls, 'a short drawer scrolls instead of clipping').toBe(true);
      } finally {
        await close();
      }
    });

  for (const size of DRAWER_SIZES)
    it(`${size.name}: any other left-side view keeps its own scrolling`, async () => {
      const { tab, close } = await openDrawer(size);
      try {
        const read = await tab.evaluate(() => {
          // A generic tall side view (a screen or a panel stack that is NOT the ferret list) drawn in the same slot.
          const slot = document.querySelector('.fy-drawer__list') as HTMLElement;
          slot.removeAttribute('data-holds');
          const tall = document.createElement('div');
          tall.style.height = '2000px';
          tall.style.flex = 'none';
          slot.replaceChildren(tall);
          const before = slot.scrollTop;
          slot.scrollTop = 300;
          return {
            overflowY: getComputedStyle(slot).overflowY,
            range: slot.scrollHeight - slot.clientHeight,
            moved: slot.scrollTop - before,
          };
        });
        expect(read.overflowY, 'the slot scrolls').toBe('auto');
        expect(read.range, 'it has a scroll range').toBeGreaterThan(300);
        expect(read.moved, 'a scroll moves it').toBeGreaterThan(0);
      } finally {
        await close();
      }
    });
});

// UNIT A review, blocker 3: the compact filter row keeps at least a 24px target in BOTH dimensions in every style (Retro's own
// small control is 22px), at a coarse pointer and a fine one.
describe('the drawer’s compact targets', () => {
  const CASES = [
    { style: 'retro', name: '390 coarse', width: 390, height: 844, phone: true },
    { style: 'studio', name: '390 coarse', width: 390, height: 844, phone: true },
    { style: 'retro', name: '1280 fine', width: 1_280, height: 800, phone: false },
  ] as const;
  for (const kase of CASES)
    it(`${kase.style}, ${kase.name}: Mine / All / Agents and the project-focus buttons are at least 24px each way`, async () => {
      const context = await browser.newContext({
        viewport: { width: kase.width, height: kase.height },
        deviceScaleFactor: kase.phone ? 2 : 1,
        hasTouch: kase.phone,
        isMobile: kase.phone,
      });
      const tab = await context.newPage();
      tab.setDefaultTimeout(30_000);
      try {
        await tab.goto(`${origin}/d/ws/projects?style=${kase.style}&palette=studio&mode=light`);
        if (kase.phone) {
          await tab.click('button[aria-label="Menu"]');
          await tab.waitForSelector('.fy-drawer--overlay');
        }
        await tab.waitForSelector('.fy-drawer [data-sbar-filter][aria-pressed="true"]');
        await tab.waitForSelector('.fy-drawer .fy-sbar__focus');
        await tab.waitForTimeout(300);
        const read = await tab.evaluate(() => {
          const size = (node: Element) => {
            const box = node.getBoundingClientRect();
            return { width: box.width, height: box.height };
          };
          // The shortest folder name there is: the button must not shrink to the word.
          const focus = [...document.querySelectorAll('.fy-drawer .fy-sbar__focus')];
          const first = focus[0] as HTMLElement;
          first.textContent = 'a';
          return {
            coarse: matchMedia('(pointer: coarse)').matches,
            smallToken: getComputedStyle(document.documentElement).getPropertyValue('--control-h-sm-desktop').trim(),
            filters: [...document.querySelectorAll('.fy-drawer [data-sbar-filter]')].map(size),
            focus: focus.map(size),
          };
        });
        expect(read.coarse, 'the case has the pointer it names').toBe(kase.phone);
        if (kase.style === 'retro') expect(read.smallToken, 'Retro really is the 22px style').toBe('22px');
        expect(read.filters.length, 'Mine, All and Agents').toBe(3);
        expect(read.focus.length, 'the list draws project-focus buttons').toBeGreaterThan(0);
        for (const target of [...read.filters, ...read.focus]) {
          expect(target.height, 'at least 24px tall').toBeGreaterThanOrEqual(24);
          expect(target.width, 'at least 24px wide').toBeGreaterThanOrEqual(24);
        }
      } finally {
        await context.close();
      }
    });
});

// The drawer's top bar is tight (owner, 20 Dec: "the top bar still has a lot of padding"): the drawer's gap and block padding are
// one small step (--gap-xs, 4px), and the list slot starts right under Find, so Find, the divider and Mine / All / Agents are
// not a stack of 6px and 10px gaps.
// Set `FY_COMPACT_LIST_SHOTS_DIR` to keep `topbar-<width>-<mode>-<label>.png` (`FY_COMPACT_LIST_LABEL`, default `after`; with `before`
// only the shots are taken, for the comparison against the old drawer).
describe('the drawer’s top bar', () => {
  const shots = process.env.FY_COMPACT_LIST_SHOTS_DIR ?? '';
  const label = process.env.FY_COMPACT_LIST_LABEL ?? 'after';
  for (const kase of [
    { name: '390', width: 390, height: 844, phone: true, mode: 'light' },
    { name: '390', width: 390, height: 844, phone: true, mode: 'dark' },
    { name: '1280', width: 1_280, height: 800, phone: false, mode: 'light' },
    { name: '1280', width: 1_280, height: 800, phone: false, mode: 'dark' },
  ] as const)
    it(`${kase.name} ${kase.mode}: Find, the divider and the filter row sit within one small step of each other`, async () => {
      const context = await browser.newContext({
        colorScheme: kase.mode,
        viewport: { width: kase.width, height: kase.height },
        deviceScaleFactor: kase.phone ? 2 : 1,
        hasTouch: kase.phone,
        isMobile: kase.phone,
      });
      const tab = await context.newPage();
      tab.setDefaultTimeout(30_000);
      try {
        await tab.goto(`${origin}/d/ws/projects?style=studio&palette=studio&mode=${kase.mode}`);
        if (kase.phone) {
          await tab.click('button[aria-label="Menu"]');
          await tab.waitForSelector('.fy-drawer--overlay');
        }
        await tab.waitForSelector('.fy-drawer [data-sbar-filter][aria-pressed="true"]');
        await tab.waitForTimeout(300);
        if (shots !== '') {
          const { mkdir } = await import('node:fs/promises');
          await mkdir(shots, { recursive: true });
          await tab.screenshot({ path: `${shots}/topbar-${kase.name}-${kase.mode}-${label}.png` });
        }
        if (label !== 'after') return;
        const read = await tab.evaluate(() => {
          const drawer = document.querySelector('.fy-drawer') as HTMLElement;
          const find = drawer.querySelector('.fy-search') as HTMLElement;
          const list = drawer.querySelector('.fy-drawer__list') as HTMLElement;
          const filters = drawer.querySelector('.fy-sbar__filters') as HTMLElement;
          const step = parseFloat(getComputedStyle(drawer).getPropertyValue('--gap-xs')) || 4;
          return {
            step,
            gap: parseFloat(getComputedStyle(drawer).rowGap),
            findToDivider: list.getBoundingClientRect().top - find.getBoundingClientRect().bottom,
            dividerToFilters: filters.getBoundingClientRect().top - list.getBoundingClientRect().top,
          };
        });
        expect(read.gap, 'the drawer’s own gap is one small step').toBeLessThanOrEqual(read.step);
        expect(read.findToDivider, 'Find to the divider').toBeLessThanOrEqual(read.step * 2 + 1);
        expect(read.dividerToFilters, 'the divider to Mine / All / Agents').toBeLessThanOrEqual(read.step * 2 + 1);
      } finally {
        await context.close();
      }
    });
});

const PROJECT_ID = '9f3c2a54-7b1e-4d6a-9c11-2f8e77d3b901';

describe('Info › Project', () => {
  for (const viewport of VIEWPORTS)
    for (const mode of ['light', 'dark'] as const)
      it(`${viewport.name} ${mode}: names the registered project, not its id`, async () => {
        const context = await browser.newContext({
          viewport: { width: viewport.width, height: viewport.height },
          colorScheme: mode,
          deviceScaleFactor: viewport.phone ? 2 : 1,
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
        });
        const tab = await context.newPage();
        tab.setDefaultTimeout(30_000);
        try {
          await tab.goto(`${origin}/d/ws/ferrets/zoe/chat?project=1&theme=studio-${mode}`);
          // The header's Options menu, not the drawer's separate "Ferret list options" button.
          await tab.getByRole('button', { name: 'Options', exact: true }).click();
          await tab.locator('[data-info-toggle]').click();
          const row = tab.locator('[data-info-row="Project"] dd');
          await row.waitFor();
          // The project's name arrives from the machine's list; wait for it rather than for a fixed time.
          await tab
            .waitForFunction(
              () => document.querySelector('[data-info-row="Project"] dd')?.textContent?.includes('lighthouse-billing'),
              undefined,
              { timeout: 8_000 },
            )
            .catch(() => undefined);
          const text = (await row.textContent()) ?? '';
          expect(text, 'the project the machine registered').toContain('lighthouse-billing');
          expect(text, 'not its id').not.toContain(PROJECT_ID);
          if (shotsDir !== '') {
            // A phone's sheet opens half-height: bring the row into the shot.
            await row.scrollIntoViewIfNeeded();
            await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${mode}-info-project.png`) });
          }
        } finally {
          await context.close();
        }
      });
});
