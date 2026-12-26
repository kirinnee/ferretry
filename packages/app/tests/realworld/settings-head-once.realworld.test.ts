/**
 * J6 with J14 (UI pass, 26 Dec 2026): THE HEAD OF SETTINGS. Real browser over the real app (`fixtures/mobile-scene.tsx`), Paint dark; numbers printed as `J6 ...`.
 *   - wide (1440 x 900) and the phone's list (390 x 844): "Settings", the computer's name and "Online" stand in ONE line (their tops are within 6 px);
 *   - a phone, a page inside Settings (Logins): the bar says "‹ Logins" and nothing else of a head is seen: no "‹ Settings" line, no machine
 *     line, no second "Logins" title (it is 1 x 1 px for screen readers), and the first content starts under the bar;
 *   - wide, the open page's row in the list stands inside the list with 8 px or more under it.
 * The relay line is a unit row (`relay-fallback-where.test.tsx`): this scene has no router that falls back.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(120_000);

const sceneHost = visualScene({
  entry: new URL('../integration/fixtures/mobile-scene.tsx', import.meta.url).pathname,
  shots: 'LOOK_PAGES',
});
const LOOK = 'theme=watercolour-dark&style=paint';

describe('the Settings head (J6, J14)', () => {
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const)
    it(`${width}: Settings, the computer and Online are one line`, () =>
      sceneHost.open({ width, height, scheme: 'dark' }, async (page, run) => {
        await run.goto(`/d/ws/settings?${LOOK}`);
        await page.waitForSelector('.fy-settings-head .fy-settings-machine', { timeout: 60_000 });
        await settled(page, { within: 30_000 });
        const read = await page.evaluate(() => {
          const top = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
          const h1 = top('.fy-settings-head h1');
          const name = top('.fy-settings-machine__name');
          const state = top('.fy-settings-machine__state');
          const head = top('.fy-settings-head');
          const first = document.querySelector('.fy-settings-nav')?.getBoundingClientRect();
          return {
            h1Top: Math.round(h1?.top ?? -1),
            h1Bottom: Math.round(h1?.bottom ?? -1),
            nameTop: Math.round(name?.top ?? -1),
            stateTop: Math.round(state?.top ?? -1),
            headHeight: Math.round(head?.height ?? -1),
            navTop: Math.round(first?.top ?? -1),
            h1Visible: (h1?.width ?? 0) > 1,
          };
        });
        process.stdout.write(`J6 ${width} ${JSON.stringify(read)}\n`);
        await run.shot(page, `${width}-settings`);
        if (width > 600) expect(read.h1Visible, 'wide: the page heading is drawn').toBe(true);
        expect(
          read.nameTop >= read.h1Top - 2 && read.nameTop < read.h1Bottom,
          `${width}: Settings (${read.h1Top}-${read.h1Bottom}) and the computer (${read.nameTop}) share a line`,
        ).toBe(true);
        expect(
          Math.abs(read.nameTop - read.stateTop),
          `${width}: the computer and Online share a line`,
        ).toBeLessThanOrEqual(6);
        expect(run.errors).toEqual([]);
      }));

  it('390: a page inside Settings says "‹ Logins" in the bar and draws no second head', () =>
    sceneHost.open({ width: 390, height: 844, scheme: 'dark' }, async (page, run) => {
      await run.goto(`/d/ws/settings/logins/logins?${LOOK}`);
      await page.waitForSelector('.fy-phone-title .fy-settings-back', { timeout: 60_000 });
      await settled(page, { within: 30_000 });
      const read = await page.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
        const seen = (selector: string) => {
          const r = box(selector);
          return r !== undefined && r.width > 1 && r.height > 1;
        };
        const content = document.querySelector('.fy-settings-page');
        const bar = box('.fy-phone-title');
        return {
          backText: document.querySelector('.fy-phone-title .fy-settings-back')?.textContent ?? '',
          backs: document.querySelectorAll('.fy-settings-back').length,
          barName: seen('.fy-phone-title__text'),
          machineSeen: seen('.fy-settings-machine'),
          h1Seen: seen('.fy-settings-head h1'),
          titleSeen: seen('.fy-settings-title'),
          barBottom: Math.round(bar?.bottom ?? -1),
          contentTop: Math.round(content?.getBoundingClientRect().top ?? -1),
          firstText: (content?.querySelector('h2, h3, p, label, button')?.textContent ?? '').slice(0, 40),
        };
      });
      process.stdout.write(`J14 ${JSON.stringify(read)}\n`);
      await run.shot(page, '390-settings-logins');
      expect(read.backText).toBe('‹ Logins');
      expect(read.backs, 'one way back').toBe(1);
      expect(read.barName, "the bar's own name stands aside").toBe(false);
      expect(read.machineSeen, 'no machine line').toBe(false);
      expect(read.h1Seen, 'no Settings title').toBe(false);
      expect(read.titleSeen, 'no second Logins title').toBe(false);
      expect(
        read.contentTop - read.barBottom,
        'the content starts right under the bar (32 px at most)',
      ).toBeLessThanOrEqual(32);
      expect(run.errors).toEqual([]);
    }));

  it('1440: the open page row stands inside the list with 8 px under it, however far down it is', () =>
    sceneHost.open({ width: 1440, height: 500, scheme: 'dark' }, async (page, run) => {
      await run.goto(`/d/ws/settings/warden/warden?${LOOK}`);
      await page.waitForSelector('.fy-settings-nav .fy-tab--active', { timeout: 60_000 });
      await settled(page, { within: 30_000 });
      const read = await page.evaluate(() => {
        const row = document.querySelector('.fy-settings-nav .fy-tab--active') as HTMLElement;
        const r = row.getBoundingClientRect();
        let scroller: HTMLElement | null = row.parentElement;
        while (scroller !== null && scroller.scrollHeight <= scroller.clientHeight + 1)
          scroller = scroller.parentElement;
        const edge = (scroller ?? document.documentElement).getBoundingClientRect();
        return {
          rowTop: Math.round(r.top),
          rowBottom: Math.round(r.bottom),
          edgeTop: Math.round(edge.top),
          edgeBottom: Math.round(Math.min(edge.bottom, window.innerHeight)),
          scroller: scroller?.className ?? 'none',
        };
      });
      process.stdout.write(`J6 row ${JSON.stringify(read)}\n`);
      await run.shot(page, '1440-settings-row');
      expect(read.rowBottom + 8, 'the open row has 8 px under it inside the list').toBeLessThanOrEqual(read.edgeBottom);
      expect(read.rowTop, 'and is not above the list').toBeGreaterThanOrEqual(read.edgeTop);
      expect(run.errors).toEqual([]);
    }));
});
