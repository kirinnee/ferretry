/**
 * The folding pages (Time, Calls, Pack, Context, Insights) in a real browser, over invented data: ONE page load at 390 px, light, with
 * all five pages under each other (`?page=all`; Time three times: Timeline, Calls, Pack). It proves each distinct behaviour once:
 * every section closed with a heading of at least 44 px and nothing sideways, then all open and nothing sideways, the Show or hide
 * menu of each page, the Context citation with "read again", and Cool in Context and Time with "counted". No cropping, no pictures.
 *
 * MOVED to tests/realworld/folds.visual.test.ts (nightly, docs/standards/testing "Moving a matrix"): the whole grid of 30 cells (every
 * page at 390 and 1280, light, dark and Paint) with every assertion and the pictures (`FY_FOLDS_SHOTS_DIR`). The rig is
 * tests/integration/support/folds-rig.ts.
 */
import { expect, it } from 'bun:test';
import { settled } from '@ferretry/app/testing/browser';
import { foldsScene, outsideContext, sideways, toggles } from '../support/folds-rig.ts';

const scene = foldsScene();
const SECTIONS = ['time', 'calls', 'pack', 'context', 'insights'] as const;

it('all five folding pages, in one load at 390 light: closed and tall enough, open and fitting, the menus, Cool and the citation', () =>
  scene.open({ width: 390, height: 900, scheme: 'light' }, async (page, run) => {
    await run.goto('/?page=all&theme=studio-light');
    await page.waitForSelector('[data-time-panel]');
    // The second and third Time are Calls and Pack, each in its own section.
    await page.locator('[data-scene-page="calls"]').getByRole('radio', { name: 'Calls' }).click();
    await page.locator('[data-scene-page="pack"]').getByRole('radio', { name: 'Pack' }).click();
    await page.waitForFunction(() => document.querySelectorAll('[data-fold-controls]').length === 5);
    await settled(page);

    // Closed: every heading is a button of at least 44 px, every section is closed, and nothing runs sideways.
    expect(await sideways(page)).toBe(0);
    const heads = await toggles(page);
    expect(heads.length).toBeGreaterThan(SECTIONS.length);
    for (const toggle of heads) {
      expect(toggle.open).toBe('false');
      expect(toggle.height).toBeGreaterThanOrEqual(44);
    }

    // Open all: five pages, five buttons; nothing runs sideways.
    for (const each of await page.locator('[data-fold-open-all]').all()) await each.click();
    await settled(page);
    expect(await sideways(page)).toBe(0);

    // The Show or hide menu of every page fits, one at a time (a menu closes on a click outside it).
    const shows = page.locator('[data-fold-show]');
    expect(await shows.count()).toBe(SECTIONS.length);
    for (let at = 0; at < SECTIONS.length; at += 1) {
      await shows.nth(at).click();
      await page.waitForSelector('[data-fold-menu]');
      expect(await sideways(page)).toBe(0);
      await shows.nth(at).click();
    }

    // A citation shows its evidence in place, and Cool draws more on the same page: Context stays inside its panel.
    expect(await outsideContext(page)).toEqual([]);
    await page.locator('[data-context-citation]').first().click();
    await page.waitForSelector('[data-context-evidence]');
    expect(await page.locator('[data-context-evidence]').textContent()).toContain('read again');
    expect(await outsideContext(page)).toEqual([]);

    // Cool in Context and in Time: nothing runs sideways, and Time's total says what is counted.
    const cool = page.locator('[data-segment="cool"]');
    expect(await cool.count()).toBe(2);
    for (const each of await cool.all()) await each.click();
    await page.waitForFunction(() => document.querySelectorAll('[data-donut]').length >= 2);
    await settled(page);
    expect(await sideways(page)).toBe(0);
    expect(await outsideContext(page)).toEqual([]);
    expect(await page.locator('[data-scene-page="time"] [data-donut-centre]').textContent()).toContain('counted');
    expect(run.errors).toEqual([]);
  }));
