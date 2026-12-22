/**
 * THE LIVE CONNECTION BLOCK IN A REAL BROWSER over fake data (`fixtures/connection-stats-scene.tsx`): it opens inside the
 * machine's Connection card and inside the slow-connection panel, shows every figure in plain words, and nothing scrolls
 * sideways at phone width.
 *
 * Set `FY_CONNECTION_STATS_SHOTS_DIR` to keep the pictures (1280 and 390, light and dark; `before-` is the card without the
 * block, `after-` with it).
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { cells, sharedChromium, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(90_000);

const visual = visualScene({
  entry: 'fixtures/connection-stats-scene.tsx',
  from: import.meta.dir,
  shots: 'CONNECTION_STATS',
});
/** The page's own rules, added to every page the way the scene's html used to carry them. */
const PAGE_CSS = 'html, body, #root { height: 100%; margin: 0; }';
const FILL_PAGE = `const style = document.createElement('style'); style.textContent = ${JSON.stringify(PAGE_CSS)}; document.documentElement.append(style);`;

const shotsDir = process.env.FY_CONNECTION_STATS_SHOTS_DIR ?? '';

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 900, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;
const THEMES = ['studio-light', 'studio-dark'] as const;

describe('the live connection block', () => {
  for (const viewport of cells(
    VIEWPORTS.flatMap(v => THEMES.map(theme => ({ ...v, theme, scheme: theme.endsWith('dark') ? 'dark' : 'light' }))),
  ))
    for (const theme of THEMES.filter(item => item === viewport.theme))
      it(`shows the figures on the card and in the slow-connection panel (${viewport.name}, ${theme})`, async () => {
        const context = await (await sharedChromium()).newContext({
          viewport: { width: viewport.width, height: viewport.height },
          deviceScaleFactor: viewport.phone ? 2 : 1,
          hasTouch: viewport.phone,
          isMobile: viewport.phone,
        });
        await context.addInitScript(FILL_PAGE);
        const origin = visual.origin();
        await context.route('**/*', async route =>
          new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
        );
        const tab = await context.newPage();
        const noSideScroll = async () =>
          expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        try {
          // BEFORE: the card as it was, opened, and the slow-connection panel with only its reason.
          await tab.goto(`${origin}/?theme=${theme}&stats=off`);
          await tab.locator('[data-connection-details-toggle]').click();
          expect(await tab.locator('[data-connection-stats]').count()).toBe(0);
          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `before-card-${viewport.name}-${theme}.png`) });
          await tab.locator('[data-link-indicator-button]').click();
          await tab.locator('[data-link-indicator-panel]').waitFor({ state: 'visible' });
          await tab.locator('[data-link-indicator-info]').click();
          expect(await tab.locator('[data-link-indicator-panel] [data-connection-stats]').count()).toBe(0);
          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `before-panel-${viewport.name}-${theme}.png`) });

          // AFTER: the same, with the block.
          await tab.goto(`${origin}/?theme=${theme}`);
          await tab.locator('[data-connection-details-toggle]').click();
          const card = tab.locator('[data-active-carrier] [data-connection-stats]');
          await card.waitFor({ state: 'visible' });
          const read = async (id: string) => await card.locator(`[data-stat="${id}"] dd`).innerText();
          expect(await read('carrier')).toBe('Relay');
          expect(await read('ping')).toMatch(/^\d+ ms$/u);
          expect(await read('median')).toMatch(/^\d+ ms$/u);
          expect(await read('missed')).toBe('4%');
          expect(await read('drops')).toBe('2');
          expect(await read('in')).toBe('3.8 KB/s');
          expect(await read('out')).toBe('210 B/s');
          expect(await card.locator('[data-stat="loss"]').count()).toBe(0);
          await noSideScroll();
          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `after-card-${viewport.name}-${theme}.png`) });

          await tab.locator('[data-link-indicator-button]').click();
          const panel = tab.locator('[data-link-indicator-panel]');
          await panel.waitFor({ state: 'visible' });
          await panel.locator('[data-link-indicator-info]').click();
          await panel.locator('[data-connection-stats]').waitFor({ state: 'visible' });
          const box = await panel.boundingBox();
          expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
          expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(viewport.width);
          expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(viewport.height);
          await noSideScroll();
          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `after-panel-${viewport.name}-${theme}.png`) });

          // WebRTC adds the path's own loss figure.
          await tab.goto(`${origin}/?theme=${theme}&carrier=webrtc`);
          await tab.locator('[data-connection-details-toggle]').click();
          await tab.locator('[data-active-carrier] [data-stat="loss"] dd').waitFor({ state: 'visible' });
          await tab.waitForFunction(
            () => document.querySelector('[data-active-carrier] [data-stat="loss"] dd')?.textContent === '2%',
          );
          await noSideScroll();
          if (shotsDir !== '')
            await tab.screenshot({ path: join(shotsDir, `after-card-webrtc-${viewport.name}-${theme}.png`) });
        } finally {
          await context.close();
        }
      });
});

describe('the live connection block lays out by its own width', () => {
  const open = async (enlarged: boolean) => {
    const context = await (await sharedChromium()).newContext({ viewport: { width: 1_280, height: 900 } });
    await context.addInitScript(FILL_PAGE);
    const origin = visual.origin();
    await context.route('**/*', async route =>
      new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
    );
    const tab = await context.newPage();
    await tab.goto(`${origin}/?theme=studio-light`);
    if (enlarged)
      // The Accessible look with the browser's 24px minimum font size: every small step is lifted to 24px.
      await tab.evaluate(() => {
        document.documentElement.dataset.style = 'accessible';
        document.documentElement.style.setProperty('--text-xs', '24px');
        document.documentElement.style.setProperty('--text-sm', '24px');
      });
    return { context, tab };
  };
  const columns = (tab: Awaited<ReturnType<typeof open>>['tab'], scope: string) =>
    tab.evaluate(
      selector =>
        getComputedStyle(document.querySelector(`${selector} [data-connection-stats] dl`) as Element)
          .gridTemplateColumns.split(' ')
          .filter(part => part !== '').length,
      scope,
    );

  // Labels (and figures) whose text reaches past their own cell, the container, or the window.
  const outsideTheirCell = (tab: Awaited<ReturnType<typeof open>>['tab'], scope: string) =>
    tab.evaluate(selector => {
      const container = (document.querySelector(selector) as HTMLElement).getBoundingClientRect();
      return [...document.querySelectorAll(`${selector} [data-stat]`)].flatMap(cell => {
        const cellBox = cell.getBoundingClientRect();
        return [...cell.querySelectorAll('dt, dd')]
          .filter(label => {
            const range = document.createRange();
            range.selectNodeContents(label);
            const text = range.getBoundingClientRect();
            return (
              text.right > cellBox.right + 0.5 || text.right > container.right + 0.5 || text.right > window.innerWidth
            );
          })
          .map(label => label.textContent);
      });
    }, scope);

  it('keeps two columns in the narrow popover and every label inside its cell, at enlarged text', async () => {
    const { context, tab } = await open(true);
    try {
      await tab.locator('[data-link-indicator-button]').click();
      const panel = tab.locator('[data-link-indicator-panel]');
      await panel.locator('[data-link-indicator-info]').click();
      await panel.locator('[data-connection-stats]').waitFor({ state: 'visible' });
      expect(await columns(tab, '[data-link-indicator-panel]')).toBe(2);
      const outside = await outsideTheirCell(tab, '[data-link-indicator-panel]');
      expect(outside, 'labels that leave their cell').toEqual([]);
    } finally {
      await context.close();
    }
  });

  it('keeps every label of the relay figure inside its cell on the Home card at enlarged text', async () => {
    const { context, tab } = await open(true);
    try {
      await tab.locator('[data-connection-details-toggle]').click();
      await tab.locator('[data-active-carrier] [data-connection-stats]').waitFor({ state: 'visible' });
      expect(await tab.locator('[data-active-carrier] [data-stat="ping"] dt').innerText()).toContain('(to Cloudflare)');
      expect(await outsideTheirCell(tab, '[data-active-carrier]'), 'labels that leave their cell').toEqual([]);
    } finally {
      await context.close();
    }
  });

  it('gives the Connection card on a wide Home three columns', async () => {
    const { context, tab } = await open(false);
    try {
      await tab.locator('[data-connection-details-toggle]').click();
      await tab.locator('[data-active-carrier] [data-connection-stats]').waitFor({ state: 'visible' });
      expect(await columns(tab, '[data-active-carrier]')).toBe(3);
    } finally {
      await context.close();
    }
  });
});
