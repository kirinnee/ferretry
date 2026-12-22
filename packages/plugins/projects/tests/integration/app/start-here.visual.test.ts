/**
 * r11 S8 in a real browser: New ferret lists the owner's projects FIRST, and the project page starts a ferret THERE.
 *
 * The owner's line (via britnee): "how do I start it in a project?" New ferret's Folder box said "No ferret has been
 * started in a folder yet" on a machine with projects and no ferret history, and the project page had a second, weaker
 * start form (full-width buttons, a typed runtime, a raw mono sentence). Fake daemon, no network. Set
 * `FY_START_HERE_SHOTS_DIR` to keep `<viewport>-<scheme>-<shot>.png`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright-core';
import { cells, settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const scene = visualScene({ entry: 'fixtures/start-here-scene.tsx', from: import.meta.dir, shots: 'START_HERE' });

/** The phone-light row is first: the sample takes the first match. Every STATE (test) runs in the default run. */
const GRID = [
  { name: '390', width: 390, height: 844, phone: true, scheme: 'light' },
  { name: '390', width: 390, height: 844, phone: true, scheme: 'dark' },
  { name: '1280', width: 1_280, height: 800, phone: false, scheme: 'light' },
  { name: '1280', width: 1_280, height: 800, phone: false, scheme: 'dark' },
] as const;

/** One page per cell, opened on first use and kept for the whole file: a test navigates it, it never opens a context of its own. */
const CELLS = cells(GRID).map(cell => ({ cell, live: scene.page(cell) }));

const calls = (tab: Page) => tab.evaluate(() => (window as unknown as { __calls: { route: string }[] }).__calls);

const withTab = async (
  entry: (typeof CELLS)[number],
  run: (
    tab: Page,
    open: (query: string, ready: string) => Promise<void>,
    shot: (name: string) => Promise<void>,
  ) => Promise<void>,
): Promise<void> => {
  const { cell, live } = entry;
  const { page: tab, run: scenery } = await live.get();
  const open = async (query: string, ready: string): Promise<void> => {
    await scenery.goto(`/?theme=studio-${cell.scheme}&${query}`);
    await tab.waitForSelector(ready, { timeout: 15_000 });
    await settled(tab);
  };
  const shot = async (name: string): Promise<void> => {
    await scenery.shot(tab, `${cell.name}-${cell.scheme}-${name}`, { fullPage: true });
  };
  await run(tab, open, shot);
};

const CHOSEN = '[data-chosen-folder]';
const chosen = (tab: Page): Promise<string | null> => tab.locator(CHOSEN).getAttribute('data-chosen-folder');
const noSideways = async (tab: Page): Promise<void> => {
  const widths = await tab.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(widths.scroll, 'no sideways scroll').toBeLessThanOrEqual(widths.client);
};

describe('New ferret: where it works (Folder | Project)', () => {
  for (const entry of CELLS) {
    const { cell } = entry;
    {
      const surface = cell.phone ? 'sheet' : 'panel';

      it(`Project (the default with projects): the shared switch sheet picks a project's folder (${cell.name}, ${cell.scheme})`, () =>
        withTab(entry, async (tab, open, shot) => {
          await open('view=new&projects=2', '[data-where-project-trigger]');
          const state = await tab.evaluate(() => ({
            pressed: [...document.querySelectorAll('[data-new-ferret-where-switch] [role="radio"]')].map(button => [
              button.textContent,
              button.getAttribute('aria-checked'),
            ]),
            height: document.querySelector('[data-where-project-trigger]')?.getBoundingClientRect().height ?? 0,
            label: document.querySelector('label[for]')?.getAttribute('for') ?? undefined,
            triggerId: document.querySelector('[data-where-project-trigger]')?.id,
          }));
          expect(state.pressed).toEqual([
            ['Project', 'true'],
            ['Folder', 'false'],
          ]);
          expect(
            state.height,
            'a finger-sized target on a phone, the compact control on a desktop',
          ).toBeGreaterThanOrEqual(cell.phone ? 44 : 32);
          expect(state.triggerId, 'the page label points at the control').toBe(state.label);
          await noSideways(tab);
          await shot('project');

          await tab.locator('[data-where-project-trigger]').click();
          await tab.waitForSelector('[data-switch-row]');
          expect(
            await tab.locator(`[data-project-switch="${cell.phone ? 'sheet' : 'dialog'}"]`).count(),
            'a sheet on a phone, a dialog on a desktop',
          ).toBe(1);
          const rows = await tab
            .locator('[data-switch-row] button[title]')
            .evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().height));
          expect(rows).toHaveLength(2);
          console.info(
            `[o9-9] ${cell.name} ${cell.scheme}: project row heights ${rows.map(height => height.toFixed(0)).join('/')}`,
          );
          for (const height of rows) expect(height, 'a row is a touch target').toBeGreaterThanOrEqual(43.5);
          await noSideways(tab);
          await settled(tab); // the sheet's slide-in
          await shot('project-open');

          await tab.locator('[data-switch-search]').fill('fake-org');
          expect(await tab.locator('[data-switch-row]').count(), 'search narrows by repository').toBe(1);
          await tab.locator('[data-switch-search]').fill('');
          await tab.locator('[data-switch-row] button[title]').nth(1).click();
          expect(await chosen(tab)).toBe('/fake/p2');
          await tab.waitForSelector('[data-switch-row]', { state: 'detached' });
          expect(await tab.locator('[data-where-project-trigger]').textContent()).toContain('project-2');
          await shot('project-picked');

          // Linking GitHub is offered beside the chip for the chosen project, in the open draft: no navigation, nothing picked.
          const link = tab.locator('[data-where-link-github]');
          await link.waitFor();
          expect(await link.textContent(), 'project-2 has no account yet').toBe('Link GitHub');
          const size = await link.boundingBox();
          expect(size?.height ?? 0, 'a finger-sized target on a phone').toBeGreaterThanOrEqual(cell.phone ? 43.5 : 24);
          expect((size?.x ?? 0) + (size?.width ?? 0), 'inside the viewport').toBeLessThanOrEqual(cell.width);
          await link.click();
          await tab.waitForSelector('[data-where-link-panel]');
          expect(await chosen(tab), 'linking picks nothing else').toBe('/fake/p2');
          await noSideways(tab);
          await shot('project-link-github');
        }));

      it(`Folder: recent folders are one-tap, and Browse opens the project-setup finder (${cell.name}, ${cell.scheme})`, () =>
        withTab(entry, async (tab, open, shot) => {
          await open('view=new&projects=2&recent=3', '[data-where-project-trigger]');
          await tab.getByRole('radio', { name: 'Folder', exact: true }).click();
          await tab.waitForSelector('[data-new-ferret-where-folder]');
          expect(await tab.locator('[data-where-recent-folder]').count()).toBe(3);
          await noSideways(tab);
          await shot('folder');

          await tab.locator('[data-where-recent-folder]').nth(1).click();
          expect(await chosen(tab)).toBe('/fake/work/web-redesign');
          expect(await tab.locator('#fy-new-ferret-folder').inputValue()).toBe('/fake/work/web-redesign');

          await tab.locator('[data-where-browse]').click();
          await tab.waitForSelector(`[data-where-surface="${surface}"]`);
          await tab.getByRole('button', { name: 'Use this folder' }).waitFor();
          await noSideways(tab);
          await settled(tab);
          await shot('folder-browse');
          await tab.getByRole('button', { name: 'Use this folder' }).click();
          expect(await chosen(tab)).toBe('/fake/work');
          await tab.waitForSelector(`[data-where-surface="${surface}"]`, { state: 'detached' });
        }));
    }
  }

  it('opens on Folder on a daemon with no projects', () =>
    withTab(CELLS[CELLS.length - 1] as (typeof CELLS)[number], async (tab, open) => {
      await open('view=new&projects=0', '[data-new-ferret-where-folder]');
      expect(await tab.locator('[data-where-project-trigger]').count()).toBe(0);
      expect(await tab.locator('#fy-new-ferret-folder').count()).toBe(1);
    }));
});

describe('the project page', () => {
  for (const entry of CELLS)
    for (const folder of ['checking', 'failed', 'missing'] as const) {
      const { cell } = entry;
      it(`keeps Start off while the folder is ${folder}, and says so (${cell.name}, ${cell.scheme})`, () =>
        withTab(entry, async (tab, open, shot) => {
          await open(`view=project&projects=2&folder=${folder}`, '[data-project-start-note]');
          if (folder === 'missing') await tab.waitForSelector('[data-folder-missing]');
          else await tab.waitForSelector(`[data-project-start-note="${folder === 'failed' ? 'failed' : 'checking'}"]`);
          const start = tab.getByRole('button', { name: 'Start a ferret here' });
          expect(await start.isDisabled(), 'Start is off until the folder is confirmed present').toBe(true);
          const note = (await tab.locator('[data-project-start-note]').textContent()) ?? '';
          expect(note).toContain(
            {
              checking: 'Checking that the folder is there',
              failed: 'Could not check the folder',
              missing: 'The folder is missing',
            }[folder],
          );
          // Only a known-missing folder shows the missing notice; a pending or failed read never does.
          expect(await tab.locator('[data-folder-missing]').count()).toBe(folder === 'missing' ? 1 : 0);
          expect(await tab.locator('[data-project-folder-recheck]').count()).toBe(folder === 'failed' ? 1 : 0);
          await noSideways(tab);
          await shot(`project-page-folder-${folder}`);
        }));
    }

  for (const entry of CELLS) {
    const { cell } = entry;
    it(`starts a ferret here with one one-line button and no form of its own (${cell.name}, ${cell.scheme})`, () =>
      withTab(entry, async (tab, open, shot) => {
        await open('view=project&projects=2', '[data-project-detail]');
        await shot('project-page');

        const buttons = tab.getByRole('button', { name: 'Start a ferret here' });
        expect(await buttons.count(), 'one start button').toBe(1);
        expect(await tab.getByRole('button', { name: /Start a ferret$/u }).count(), 'no second start').toBe(0);
        const box = await buttons.boundingBox();
        const row = await tab.evaluate(() => document.documentElement.clientWidth);
        console.info(
          `[s8] ${cell.name} ${cell.scheme}: start button ${box?.width.toFixed(1)} x ${box?.height.toFixed(1)}, viewport ${row}`,
        );
        expect(box, 'the button is drawn').not.toBeNull();
        const at = box as NonNullable<typeof box>;
        // O11 R8 (S-68): the label is ONE line at 390 as well as 1280; the button grows to its label (a fixed width wrapped it).
        expect(at.x + at.width, 'inside the viewport').toBeLessThanOrEqual(row);
        const lines = await buttons.evaluate(button => {
          const range = document.createRange();
          range.selectNodeContents(button);
          return new Set([...range.getClientRects()].map(line => Math.round(line.top))).size;
        });
        expect(lines, 'Start a ferret here is one line').toBe(1);
        expect(at.height, 'one line tall, not two').toBeLessThan(60);
        expect(at.height).toBeGreaterThanOrEqual(44);
        // The label sits INSIDE the button with room on both sides (it once ran to the right edge at 390).
        const gaps = await buttons.evaluate(button => {
          const range = document.createRange();
          range.selectNodeContents(button);
          const lines = [...range.getClientRects()];
          const box = button.getBoundingClientRect();
          return {
            left: Math.min(...lines.map(line => line.left)) - box.left,
            right: box.right - Math.max(...lines.map(line => line.right)),
            fits: button.scrollWidth <= button.clientWidth + 1,
          };
        });
        console.info(`[s8] ${cell.name} ${cell.scheme}: label gaps ${gaps.left.toFixed(1)} / ${gaps.right.toFixed(1)}`);
        expect(gaps.fits, 'the label does not overflow the button').toBe(true);
        expect(Math.min(gaps.left, gaps.right), 'room on both sides of the label').toBeGreaterThanOrEqual(6);
        expect(Math.abs(gaps.left - gaps.right), 'the label is centred').toBeLessThanOrEqual(4);
        expect(await tab.locator('#project-launch-runtime, #project-launch-runtime-name').count()).toBe(0);
        expect(await tab.getByText(/^Top-level interactive/u).count(), 'no raw mono sentence').toBe(0);
        expect(await tab.getByText('Starts in this project’s folder').count()).toBe(1);

        await buttons.click();
        await tab.waitForURL(/\/d\/fake\/new\?folder=%2Ffake%2Fp1$/u);
        expect(
          (await calls(tab)).filter(call => call.route === 'POST /v1/ferrets'),
          'the page itself starts nothing',
        ).toHaveLength(0);
      }));
  }
});
