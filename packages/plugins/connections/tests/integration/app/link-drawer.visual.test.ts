/**
 * THE SLOW-CONNECTION NOTICE INSIDE THE REAL DRAWER, in a real browser over the REAL app and its REAL ferret list
 * (`link-drawer-scene.tsx` in the app's fixtures, a fake machine, no daemon): with saving data on and the notice open, it is a row of its own in the drawer's flow
 * (between the toolbar and the list), so every list filter and the list options button is still the thing under its own centre
 * (`elementFromPoint`), and at phone width the (i) is reached with Tab inside the drawer's focus trap and opens its details with Enter.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { sceneServerCommand, sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser } from 'playwright-core';

setDefaultTimeout(120_000);

const scene = new URL('../../../../../app/tests/integration/fixtures/link-drawer-scene.tsx', import.meta.url).pathname;
const PAGE = '/d/ws/projects?theme=studio-light';
const VIEWPORTS = [
  { name: '884', width: 884, height: 1_000, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;

let browser: Browser;
let server: ReturnType<typeof Bun.spawn> | undefined;
let origin = '';

beforeAll(async () => {
  browser = await sharedChromium();
  server = Bun.spawn(sceneServerCommand(scene), { stderr: 'inherit', stdout: 'pipe' });
  const reader = (server.stdout as ReadableStream<Uint8Array>).getReader();
  const first = await reader.read();
  origin = (JSON.parse(new TextDecoder().decode(first.value).trim().split('\n')[0] as string) as { origin: string })
    .origin;
  const warm = await browser.newContext({ viewport: { width: 1_440, height: 900 } });
  try {
    const page = await warm.newPage();
    await page.goto(`${origin}${PAGE}`, { timeout: 180_000 });
    await page.waitForSelector('.fy-drawer [data-ferret-new]', { timeout: 180_000 });
  } finally {
    await warm.close();
  }
}, 400_000);

afterAll(() => server?.kill());

/** A browser that says saving data is on, so the slow-link mode turns on by itself. */
const SAVING_DATA = `Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true, effectiveType: '4g', rtt: 50, addEventListener() {}, removeEventListener() {} } });`;

describe('the slow-connection notice in the drawer', () => {
  for (const viewport of VIEWPORTS)
    it(`${viewport.name}: opens in its own row and covers no list control`, async () => {
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        deviceScaleFactor: viewport.phone ? 2 : 1,
        hasTouch: viewport.phone,
        isMobile: viewport.phone,
      });
      await context.addInitScript(SAVING_DATA);
      const tab = await context.newPage();
      tab.setDefaultTimeout(30_000);
      try {
        await tab.goto(`${origin}${PAGE}`);
        if (viewport.phone) {
          await tab.click('button[aria-label="Menu"]');
          await tab.waitForSelector('.fy-drawer--overlay');
        }
        await tab.waitForSelector('.fy-drawer [data-ferret-list] [data-sbar-filter]');
        await tab.click('.fy-drawer [data-link-indicator-button]');
        await tab.waitForSelector('[data-link-indicator-panel]');
        const read = await tab.evaluate(() => {
          const drawer = document.querySelector('.fy-drawer') as HTMLElement;
          const panel = document.querySelector('[data-link-indicator-panel]') as HTMLElement;
          const bar = drawer.querySelector('.fy-drawer__bar') as HTMLElement;
          const list = drawer.querySelector('[data-ferret-list]') as HTMLElement;
          const controls = [...drawer.querySelectorAll<HTMLElement>('[data-sbar-filter], [data-sbar-options]')];
          const box = panel.getBoundingClientRect();
          return {
            inDrawer: drawer.contains(panel),
            position: getComputedStyle(panel).position,
            lines: panel.querySelector('[data-link-indicator-line]')?.getBoundingClientRect().height ?? 0,
            below: box.top >= bar.getBoundingClientRect().bottom - 0.5,
            above: box.bottom <= list.getBoundingClientRect().top + 0.5,
            controls: controls.map(control => {
              const at = control.getBoundingClientRect();
              const hit = document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2);
              return {
                name: control.getAttribute('data-sbar-filter') ?? 'options',
                reachable: hit !== null && (hit === control || control.contains(hit)),
              };
            }),
          };
        });
        expect(read.inDrawer, 'the notice is drawn inside the drawer').toBe(true);
        expect(read.position, 'in the flow, not an overlay').not.toBe('fixed');
        expect(read.below && read.above, 'its own row between the toolbar and the list').toBe(true);
        expect(read.lines, 'one line, with its (i)').toBeLessThanOrEqual(48);
        expect(read.controls.map(control => control.name).sort()).toEqual(
          ['all', 'auto', 'interactive', 'options'].sort(),
        );
        for (const control of read.controls)
          expect(control.reachable, `${control.name} is the thing under its own centre`).toBe(true);
      } finally {
        await context.close();
      }
    });

  for (const viewport of VIEWPORTS)
    it(`${viewport.name}: with the notice open, each filter and the list options take their FIRST ${viewport.phone ? 'tap' : 'click'}`, async () => {
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        deviceScaleFactor: viewport.phone ? 2 : 1,
        hasTouch: viewport.phone,
        isMobile: viewport.phone,
      });
      await context.addInitScript(SAVING_DATA);
      const tab = await context.newPage();
      tab.setDefaultTimeout(30_000);
      try {
        await tab.goto(`${origin}${PAGE}`);
        if (viewport.phone) {
          await tab.click('button[aria-label="Menu"]');
          await tab.waitForSelector('.fy-drawer--overlay');
        }
        await tab.waitForSelector('.fy-drawer [data-ferret-list] [data-sbar-filter]');
        await tab.click('.fy-drawer [data-link-indicator-button]');
        await tab.waitForSelector('[data-link-indicator-panel]');
        const press = async (selector: string): Promise<void> => {
          // A real pointer press at the control's centre: a tap on a phone, a mouse click otherwise.
          if (viewport.phone) await tab.locator(selector).tap();
          else await tab.locator(selector).click();
        };
        const filters = await tab.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>('.fy-drawer [data-sbar-filter]')].map(filter => ({
            mode: filter.getAttribute('data-sbar-filter') as string,
            pressed: filter.getAttribute('aria-pressed') === 'true',
          })),
        );
        expect(filters.map(filter => filter.mode).sort()).toEqual(['all', 'auto', 'interactive']);
        // The filter that starts pressed goes last, so every press changes something that can be seen.
        const order = [...filters.filter(filter => !filter.pressed), ...filters.filter(filter => filter.pressed)];
        for (const filter of order) {
          const selector = `.fy-drawer [data-sbar-filter="${filter.mode}"]`;
          await press(selector);
          expect(
            await tab.locator(selector).getAttribute('aria-pressed'),
            `${filter.mode} is selected on its first press`,
          ).toBe('true');
          expect(await tab.locator('[data-link-indicator-panel]').count(), 'the notice stays open').toBe(1);
        }
        const options = '.fy-drawer [data-sbar-options]';
        expect(await tab.locator(options).getAttribute('aria-expanded')).toBe('false');
        await press(options);
        expect(
          await tab.locator(options).getAttribute('aria-expanded'),
          'the options menu opens on its first press',
        ).toBe('true');
        expect(await tab.locator('[data-link-indicator-panel]').count(), 'the notice stays open').toBe(1);
      } finally {
        await context.close();
      }
    });

  it('390: the (i) is reached by Tab inside the drawer and opens its details with Enter', async () => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      hasTouch: true,
      isMobile: true,
    });
    await context.addInitScript(SAVING_DATA);
    const tab = await context.newPage();
    tab.setDefaultTimeout(30_000);
    try {
      await tab.goto(`${origin}${PAGE}`);
      await tab.click('button[aria-label="Menu"]');
      await tab.waitForSelector('.fy-drawer--overlay');
      await tab.waitForSelector('.fy-drawer [data-link-indicator-button]');
      const focused = async (attribute: string): Promise<boolean> =>
        await tab.evaluate(attribute => document.activeElement?.hasAttribute(attribute) === true, attribute);
      await tab.focus('.fy-drawer [data-link-indicator-button]');
      await tab.keyboard.press('Enter');
      await tab.waitForSelector('[data-link-indicator-panel]');
      for (let step = 0; step < 6 && !(await focused('data-link-indicator-info')); step += 1)
        await tab.keyboard.press('Tab');
      expect(await focused('data-link-indicator-info'), 'Tab reaches the (i) from inside the drawer').toBe(true);
      await tab.keyboard.press('Enter');
      await tab.waitForSelector('[data-link-indicator-detail]');
      expect(await tab.locator('[data-link-indicator-detail]').innerText()).toContain('Voice stays on the machine');
    } finally {
      await context.close();
    }
  });
});
