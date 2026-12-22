/**
 * R10 S11: THE RUNTIMES SETTINGS TABS INSIDE THE REAL SETTINGS SHELL (`?real=runtimes`: the real tab bodies over fake reads,
 * `fixtures/settings-shell-scene.tsx`). The Settings panel is far narrower than the window (212px at 768, 264 at 820, 724 at
 * 1280), so every layout choice follows the PANEL, never the viewport; nothing scrolls sideways at any of them.
 *
 * Set `FY_SETTINGS_SHELL_SHOTS_DIR` to keep `<viewport>-<tab>.png`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { cells, settled } from '../support/browser/index.ts';
import { livePages, sweepScene } from './fixtures/live-settings-pages.ts';

setDefaultTimeout(40_000);

const shotsDir = process.env.FY_SETTINGS_SHELL_SHOTS_DIR ?? '';
const scene = sweepScene(shotsDir, { sweep: false });
// ONE page per size, loaded once: every tab, page and scheme after the first load is a live switch (the real Runtimes bodies).
const pages = livePages(scene, {}, 'real=runtimes');

/**
 * Width x scheme, riskiest first: 768 is where the panel is only 212px. The panel is a different STATE below and above 640px
 * (the profile editor's two columns), so the narrow sizes and the wide one are sampled as two lists: the default run draws
 * a phone-light and a 768-dark of the narrow list, and the 1280 pair of the wide one.
 */
const NARROW = [
  { name: '768-dark', width: 768, height: 900, phone: false, scheme: 'dark' },
  { name: '768-light', width: 768, height: 900, phone: false, scheme: 'light' },
  { name: '390-light', width: 390, height: 844, phone: true, scheme: 'light' },
  { name: '390-dark', width: 390, height: 844, phone: true, scheme: 'dark' },
] as const;
const WIDE = [
  { name: '1280-dark', width: 1_280, height: 900, phone: false, scheme: 'dark' },
  { name: '1280-light', width: 1_280, height: 900, phone: false, scheme: 'light' },
] as const;
const VARIANTS = [...cells(NARROW), ...cells(WIDE)];

/** The five tabs: the path under /d/ws/settings and one thing each must draw. */
const TABS = [
  { id: 'runtimes', path: 'runtimes/runtimes', ready: '[data-runtimes-tab]' },
  { id: 'profiles', path: 'runtimes/profiles', ready: '[data-profiles-tab], [data-profile-row]' },
  { id: 'model-sets', path: 'runtimes/model-sets', ready: '[data-component-row]' },
  { id: 'agents', path: 'runtimes/agents', ready: '[data-agents-tab]' },
  { id: 'transfer', path: 'runtimes/transfer', ready: '[data-setup-transfer]' },
] as const;

describe('Settings shell: the Runtimes tabs (S11)', () => {
  for (const variant of VARIANTS)
    for (const tabInfo of TABS)
      it.serial(`${variant.name}: ${tabInfo.id} draws in the panel and does not scroll sideways`, async () => {
        const { page: tab, problems } = await pages.show(variant, `/d/ws/settings/${tabInfo.path}`);
        tab.setDefaultTimeout(8_000);
        {
          await tab.waitForSelector(tabInfo.ready, { timeout: 8_000 }).catch(async () => {
            const seen = (
              await tab
                .locator('body')
                .innerText()
                .catch(() => '')
            ).slice(0, 800);
            throw new Error(`${tabInfo.id} did not draw ${tabInfo.ready}\n${problems.join('\n')}\nON SCREEN: ${seen}`);
          });
          await settled(tab);
          const offenders = await tab.evaluate(() => {
            const root = document.querySelector('[data-machine-settings]') as HTMLElement;
            const edge = root.getBoundingClientRect().right;
            const out: string[] = [];
            for (const el of root.querySelectorAll<HTMLElement>('*')) {
              const style = getComputedStyle(el);
              if (style.position === 'absolute' || el.closest('.sr-only') !== null) continue;
              const box = el.getBoundingClientRect();
              if (box.width === 0 || box.height === 0) continue;
              if (box.right > edge + 1)
                out.push(
                  `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 60)} right=${Math.round(box.right)} edge=${Math.round(edge)} ${(el.textContent ?? '').slice(0, 30)}`,
                );
            }
            return out.slice(0, 12);
          });
          expect(offenders, `${variant.name} ${tabInfo.id}: nothing runs past the panel`).toEqual([]);
          if (shotsDir !== '') {
            if (variant.phone) await tab.setViewportSize({ width: variant.width, height: 2400 });
            await tab.screenshot({ path: join(shotsDir, `${variant.name}-${tabInfo.id}.png`) });
            if (variant.phone) await tab.setViewportSize({ width: variant.width, height: variant.height });
          }
          expect(problems).toEqual([]);
        }
      });
});

/** The pages a row opens: the profile editor (a two-column workspace on a wide panel) and a model set. */
const DETAILS = [
  {
    id: 'profile-editor',
    path: 'runtimes/profiles',
    row: '[data-profile-row="Default"]',
    ready: '[data-profile-editor]',
  },
  {
    id: 'model-set',
    path: 'runtimes/model-sets',
    row: '[data-component-row]',
    ready: '[data-components-page="detail"]',
  },
] as const;

describe('Settings shell: the Runtimes pages a row opens (S11)', () => {
  for (const variant of VARIANTS)
    for (const detail of DETAILS)
      it.serial(`${variant.name}: ${detail.id} fits the panel`, async () => {
        const { page: tab } = await pages.show(variant, `/d/ws/settings/${detail.path}`);
        tab.setDefaultTimeout(8_000);
        {
          await tab.waitForSelector(detail.row);
          await tab.locator(detail.row).first().click();
          await tab.waitForSelector(detail.ready);
          await settled(tab);
          if (shotsDir !== '') {
            if (variant.phone) await tab.setViewportSize({ width: variant.width, height: 2600 });
            await tab.screenshot({ path: join(shotsDir, `${variant.name}-${detail.id}.png`) });
            if (variant.phone) await tab.setViewportSize({ width: variant.width, height: variant.height });
          }
          const offenders = await tab.evaluate(() => {
            const root = document.querySelector('[data-machine-settings]') as HTMLElement;
            const edge = root.getBoundingClientRect().right;
            const out: string[] = [];
            for (const el of root.querySelectorAll<HTMLElement>('*')) {
              if (getComputedStyle(el).position === 'absolute' || el.closest('.sr-only') !== null) continue;
              const box = el.getBoundingClientRect();
              if (box.width > 0 && box.height > 0 && box.right > edge + 1)
                out.push(
                  `${el.tagName.toLowerCase()} ${Math.round(box.right)}>${Math.round(edge)} ${(el.textContent ?? '').slice(0, 30)}`,
                );
            }
            return out.slice(0, 8);
          });
          expect(offenders, `${variant.name} ${detail.id}`).toEqual([]);
          if (detail.id === 'profile-editor') {
            // The two-column workspace follows the PANEL: the library sits beside the contents from 640px of panel, and under
            // 640px the library is out of the way (Add opens it) however wide the window is.
            const shape = await tab.evaluate(() => {
              const panel = (document.querySelector('[data-machine-settings]') as HTMLElement).getBoundingClientRect()
                .width;
              const library = document.querySelector('[data-profile-library]') as HTMLElement;
              const contents = document.querySelector('[data-profile-box]') as HTMLElement;
              const add = document.querySelector('[data-profile-pick]') as HTMLElement;
              return {
                panel,
                libraryShown: getComputedStyle(library).display !== 'none',
                sideBySide:
                  getComputedStyle(library).display !== 'none' &&
                  library.getBoundingClientRect().right <= contents.getBoundingClientRect().left + 1,
                addShown: getComputedStyle(add).display !== 'none',
              };
            });
            const wide = shape.panel >= 640;
            expect(shape.libraryShown, `panel ${shape.panel}px`).toBe(wide);
            expect(shape.sideBySide, `panel ${shape.panel}px`).toBe(wide);
            expect(shape.addShown, `panel ${shape.panel}px`).toBe(!wide);
            // No item row's text runs under its own move / remove buttons, and no row draws its own box.
            const rows = await tab.evaluate(() =>
              [...document.querySelectorAll<HTMLElement>('[data-profile-box] .fy-item-row')].map(row => {
                const actions = row.querySelector('.fy-item-actions') as HTMLElement;
                const a = actions.getBoundingClientRect();
                const text = [...(row.firstElementChild as HTMLElement).querySelectorAll<HTMLElement>('span')].some(
                  span => {
                    const r = span.getBoundingClientRect();
                    return (
                      span.children.length === 0 &&
                      r.width > 0 &&
                      r.left < a.right &&
                      r.right > a.left &&
                      r.top < a.bottom &&
                      r.bottom > a.top
                    );
                  },
                );
                const style = getComputedStyle(row);
                return {
                  name: row.textContent?.slice(0, 20) ?? '',
                  overlaps: text,
                  boxed: style.borderLeftWidth !== '0px',
                };
              }),
            );
            expect(rows.length).toBeGreaterThan(0);
            for (const row of rows) {
              expect(row.overlaps, `${row.name} runs under its buttons`).toBe(false);
              expect(row.boxed, `${row.name} draws a box of its own`).toBe(false);
            }
          }
        }
      });
});
