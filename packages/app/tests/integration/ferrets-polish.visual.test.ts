/**
 * THE FERRETS PLUGIN'S POLISH (B3 rows L291e, L281c, E36), in a real browser over the REAL app and its REAL ferret list
 * (`fixtures/mobile-scene.tsx`: every shipped plugin's own app half), on a fake machine only (no daemon, no network).
 *
 *  - "+ New ferret" fills the list's footer at a finger's height (owner, 10 Dec 2026: a small button floating in a narrow column looked unfinished);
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
          expect(read.height, 'a finger-sized target').toBeGreaterThanOrEqual(44);
          // THE DENSITY PASS (owner, 19 Dec): New ferret is pinned at the foot of the list column, the filter row and Find are
          // one slim line each, and a ferret row sits close to the drawer's edge.
          expect(read.dense.footGap, 'New ferret is pinned to the bottom of the list column').toBeLessThanOrEqual(1);
          expect(read.dense.segmentHeight, 'Mine / All / Agents is one slim line').toBeLessThanOrEqual(30);
          expect(read.dense.findHeight, 'Find is one slim line').toBeLessThanOrEqual(32);
          expect(read.dense.rowInset, 'a ferret row is close to the drawer edge').toBeLessThanOrEqual(8);
          expect(read.dense.groups.length, 'the list draws project groups').toBeGreaterThan(1);
          for (const group of read.dense.groups) {
            expect(group.heading, 'a group heading is one slim line').toBeLessThanOrEqual(26);
            expect(group.underHeading, 'at most 4px between a heading and its first row').toBeLessThanOrEqual(4);
            expect(group.rowHeight, 'a ferret row keeps the finger floor on a phone').toBeGreaterThanOrEqual(
              viewport.phone ? 44 : 30,
            );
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
