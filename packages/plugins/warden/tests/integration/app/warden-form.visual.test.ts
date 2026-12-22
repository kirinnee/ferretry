/**
 * THE WARDEN SETTINGS FORM in a real browser over a FIXED FAKE config (`fixtures/warden-form-scene.tsx`, no real login, key or
 * machine), inside the page rule `.fy-page label { display: block }` that once turned every flex label in a settings tab back
 * into a block. Checked at a phone (390) and a desktop (1280), light and dark:
 *  - every checkbox's box sits left of its words, and level with them when the words are one line;
 *  - the three layers sit in a row from 720px and stack below, with no box inside another;
 *  - the sweep interval draws no radio dot; the number inputs of a section share one right edge;
 *  - nothing scrolls sideways.
 * Set `FY_WARDEN_FORM_SHOTS_DIR` to keep the pictures.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { cells, sharedChromium, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const visual = visualScene({ entry: 'fixtures/warden-form-scene.tsx', from: import.meta.dir, shots: 'WARDEN_FORM' });

/** The page's own rules, added to every page the way the scene's html used to carry them. */
const PAGE_CSS =
  'html, body, #root { height: auto !important; min-height: 0 !important; overflow: visible !important; margin: 0; }';
const FILL_PAGE = `const style = document.createElement('style'); style.textContent = ${JSON.stringify(PAGE_CSS)}; document.documentElement.append(style);`;

const shotsDir = process.env.FY_WARDEN_FORM_SHOTS_DIR ?? '';

const VIEWPORTS = [
  { name: '1280', width: 1_280, height: 1_000, phone: false },
  { name: '768', width: 768, height: 1_000, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;
const THEMES = ['studio-light', 'studio-dark'] as const;
const STATES = ['all', 'rules'] as const;

describe('the Investigation login names itself whole (L215a)', () => {
  for (const viewport of cells(
    VIEWPORTS.flatMap(v => THEMES.map(theme => ({ ...v, theme, scheme: theme.endsWith('dark') ? 'dark' : 'light' }))),
  )) {
    for (const theme of THEMES.filter(item => item === viewport.theme)) {
      it(`a long login name wraps and the box grows to hold it (${viewport.name}, ${theme})`, async () => {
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
        try {
          await tab.goto(`${origin}/?theme=${theme}&login=long`);
          const login = tab.locator('[role="combobox"][aria-label="Login"]');
          await login.waitFor({ state: 'visible' });
          const text = await login.locator('.fy-sb__value').innerText();
          expect(text).toContain('build host in the east datacentre');
          const fit = await login.evaluate(button => {
            const value = button.querySelector<HTMLElement>('.fy-sb__value');
            const box = button.getBoundingClientRect();
            const words = value?.getBoundingClientRect();
            return {
              clipped:
                value === null
                  ? true
                  : value.scrollWidth > value.clientWidth || value.scrollHeight > value.clientHeight,
              height: box.height,
              wordsInside: words === undefined ? false : words.bottom <= box.bottom + 0.5 && words.right <= box.right,
              pageOverflowsX: document.documentElement.scrollWidth > window.innerWidth,
            };
          });
          expect(fit.clipped, 'the closed value is not cut off').toBe(false);
          expect(fit.wordsInside, 'the words sit inside the box').toBe(true);
          expect(fit.pageOverflowsX, 'no sideways scroll').toBe(false);
          if (viewport.phone) expect(fit.height, 'the box grew past one line').toBeGreaterThan(48);
          if (shotsDir !== '') {
            await login.scrollIntoViewIfNeeded();
            await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${theme}-long-login.png`), fullPage: true });
          }
        } finally {
          await context.close();
        }
      });
    }
  }
});

describe('the Warden settings form, over a fake config', () => {
  for (const viewport of cells(
    VIEWPORTS.flatMap(v => THEMES.map(theme => ({ ...v, theme, scheme: theme.endsWith('dark') ? 'dark' : 'light' }))),
  )) {
    for (const theme of THEMES.filter(item => item === viewport.theme)) {
      for (const state of STATES) {
        it(`lays out ${state} (${viewport.name}, ${theme})`, async () => {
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
          try {
            await tab.goto(`${origin}/?theme=${theme}&state=${state}`);
            await tab.locator('[data-warden-form]').waitFor({ state: 'visible' });
            expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

            const checks = await tab.evaluate(() =>
              [...document.querySelectorAll<HTMLLabelElement>('label.fy-wf-check')].map(label => {
                const box = label.querySelector('input')?.getBoundingClientRect();
                const words = label.querySelector('.fy-wf-check__label')?.getBoundingClientRect();
                const detail = label.querySelector('.fy-wf-check__detail') !== null;
                return {
                  display: getComputedStyle(label).display,
                  left: (box?.right ?? 1) <= (words?.left ?? 0),
                  level: Math.abs(
                    (box?.top ?? 0) + (box?.height ?? 0) / 2 - ((words?.top ?? 0) + (words?.height ?? 0) / 2),
                  ),
                  detail,
                };
              }),
            );
            expect(checks.length).toBeGreaterThan(0);
            for (const check of checks) {
              expect(check.display).toBe('flex');
              expect(check.left).toBe(true);
              if (!check.detail) expect(check.level).toBeLessThanOrEqual(2);
            }

            // The sweep interval is a segmented choice: its radios are clipped to a pixel, never drawn as dots.
            const dots = await tab.evaluate(() =>
              [...document.querySelectorAll<HTMLInputElement>('.fy-wf-seg input')].map(
                input => input.getBoundingClientRect().width,
              ),
            );
            expect(dots.length).toBeGreaterThan(0);
            for (const width of dots) expect(width).toBeLessThanOrEqual(1);

            // Layers: three in a row from 720px, stacked below; none holds another box.
            const layers = await tab.evaluate(() =>
              [...document.querySelectorAll<HTMLElement>('.fy-wf-layer')].map(layer => ({
                top: Math.round(layer.getBoundingClientRect().top),
                inner: [...layer.querySelectorAll<HTMLElement>('div, p, label, fieldset, li')].some(
                  el => parseFloat(getComputedStyle(el).borderTopWidth) > 0,
                ),
              })),
            );
            expect(layers).toHaveLength(3);
            expect(new Set(layers.map(layer => layer.top)).size).toBe(viewport.phone ? 3 : 1);
            for (const layer of layers) expect(layer.inner).toBe(false);

            // Number inputs of one section sit beside their labels: side by side on one row, or, one to a line, on one right edge.
            const edges = await tab.evaluate(() =>
              [...document.querySelectorAll<HTMLElement>('.fy-wf-fields')].map(group =>
                [...group.querySelectorAll('input')].map(input => {
                  const box = input.getBoundingClientRect();
                  return { top: Math.round(box.top), right: Math.round(box.right) };
                }),
              ),
            );
            for (const group of edges) {
              const stacked = new Set(group.map(input => input.top)).size === group.length;
              if (stacked) expect(new Set(group.map(input => input.right)).size).toBe(1);
            }

            // A number field's words and its input are one pair with a clear gap (24px+) between them, never touching.
            const gaps = await tab.evaluate(() =>
              [...document.querySelectorAll<HTMLElement>('label.fy-wf-num')].map(label => {
                const range = document.createRange();
                range.selectNodeContents(label.firstChild as Node);
                const input = label.querySelector('input')?.getBoundingClientRect();
                return Math.round((input?.left ?? 0) - range.getBoundingClientRect().right);
              }),
            );
            if (state === 'all') expect(gaps.length).toBeGreaterThan(0);
            if (!viewport.phone)
              for (const gap of gaps)
                expect(gap, 'the label words sit clear of their input').toBeGreaterThanOrEqual(24);

            // The Rules card says out loud that rules run only while the Warden is on.
            expect(await tab.locator('[data-warden-layer="Rules"]').innerText()).toContain(
              'Rules run only while Warden is on',
            );
            if (shotsDir !== '')
              await tab.screenshot({ path: join(shotsDir, `${viewport.name}-${theme}-${state}.png`), fullPage: true });
          } finally {
            await context.close();
          }
        });
      }
    }
  }
});
