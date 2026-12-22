/**
 * THE LAST CONTROL'S FOCUS RING IS NEVER CLIPPED BY THE SETTINGS SCROLLER (r11-2b K13, owner line 13: "0 clipped rings on every
 * Settings tab").
 *
 * The r11 gate walked every Settings tab with the real keyboard and found the ring of the LAST control on three tabs cut by the
 * bottom edge of the scroller (`.fy-main`): Layout (the chips "Browser", "Files", "Ferret warden", 3px, every width), Voice at 1280
 * (`input.fy-ar-range` and the "low" option, 4px) and Warden at 1280 (4px). The control sat flush on the scroller's bottom edge.
 *
 * For each of those tabs at 1280 / 768 / 390 in light and dark this test presses Tab through the REAL Settings shell (the real app
 * half of each tab over the fake sweep machine) and asks `walkFocusRings` for every stop's ring against every clipping ancestor.
 * The probe judges where the browser left the control after a native Tab, BEFORE any scrollIntoView of ours, so it measures what a
 * person sees. A stop is also required to be the page's last control for the walk to count: the last focusable inside
 * `.fy-settings-page` must have been visited and its ring must lie inside the scroller's padding box (0 px past it).
 * Set `FY_SETTINGS_LAST_RING_SHOTS_DIR` to keep `<viewport>-<scheme>-<tab>.png`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { cells, fullGrid, settled, walkFocusRings } from '../support/browser/index.ts';
import { livePages, sweepScene } from './fixtures/live-settings-pages.ts';

setDefaultTimeout(90_000);

const shotsDir = process.env.FY_SETTINGS_LAST_RING_SHOTS_DIR ?? '';
const scene = sweepScene(shotsDir);
const pages = livePages(scene);

/**
 * The matrix: width x scheme, riskiest first (the default run keeps the first phone-light and the first desktop-dark row of each list).
 * The short window is a different STATE (its own height), so it is its own list.
 */
const expandSchemes = <Row extends { readonly name: string }>(rows: readonly Row[]) =>
  rows.flatMap(row => (['dark', 'light'] as const).map(scheme => ({ ...row, scheme })));
const TALL = [
  /** The gate's geometry (r11-2): a 1000px-high desktop window, where Voice and Warden's last control sits flush on the edge. */
  { name: '1280', width: 1_280, height: 1_000, phone: false },
  { name: '768', width: 768, height: 1_000, phone: false },
  { name: '390', width: 390, height: 844, phone: true },
] as const;
/** A short window: every tab's last control sits below the fold, so a native Tab has to scroll it into view. */
const SHORT = [{ name: '1280x560', width: 1_280, height: 560, phone: false }] as const;
/**
 * The short window is ONE state drawn in two schemes, and a Tab walk of the Layout tab alone costs ~15 s: the default run keeps its
 * dark row (the nearest the sample has to a desktop-dark), the nightly grid both.
 */
const SHORT_ROWS = cells(expandSchemes(SHORT)).filter(row => fullGrid() || row.scheme === 'dark');
const VARIANT_ROWS = [...cells(expandSchemes(TALL)), ...SHORT_ROWS];
/** The three tabs whose last control sat flush on the scroller's bottom edge: the route, what proves the real controls drew, and the stops the gate saw cut. */
const TABS = [
  {
    name: 'layout',
    path: '/d/ws/settings/layouts/layout',
    ready: '.fy-chips .fy-chip-main',
    affected: /fy-chip-main/,
    shot: '.fy-chips .fy-chip-main',
  },
  {
    name: 'voice',
    path: '/d/ws/settings/voice/voice-reply',
    ready: 'input.fy-ar-range',
    affected: /fy-ar-range/,
    shot: 'input.fy-ar-range',
  },
  {
    name: 'warden',
    path: '/d/ws/settings/warden/warden',
    ready: '.fy-settings-page .fy-wf-seg__opt input[type="radio"]',
    /** The segmented choice's radio (a bare `input` stop: the LABEL paints its ring). */
    affected: /^input$/,
    shot: '.fy-settings-page .fy-wf-seg__opt input[type="radio"]:checked',
  },
] as const;

/** A walk far longer than any one Settings tab: reaching it means the Tab order never left the page, which the test refuses. */
const WALK_CAP = 400;

describe('the last control of a settings tab has its whole focus ring inside the scroller', () => {
  for (const tab of TABS)
    for (const variant of VARIANT_ROWS) {
      const scheme = variant.scheme;
      it.serial(
        `${tab.name} at ${variant.name} ${scheme}: a complete Tab walk, 0px of any ring past the scroller`,
        async () => {
          const { page } = await pages.show(variant, tab.path);
          {
            await page.waitForSelector(tab.ready, { state: 'visible', timeout: 15_000 });
            await settled(page);
            // The last focusable control inside the panel, held by IDENTITY. A focus listener records every element the real keyboard
            // reaches, so "the walk visited it" is a fact about that element, never a guess from a label.
            const last = await page.evaluate(() => {
              const focusable = [
                ...document.querySelectorAll<HTMLElement>(
                  '.fy-settings-page :is(a[href], button, input, select, textarea, [tabindex]):not([tabindex="-1"]):not(:disabled)',
                ),
              ].filter(el => el.getBoundingClientRect().width > 0 && getComputedStyle(el).visibility !== 'hidden');
              const el = focusable.at(-1);
              if (el === undefined) return null;
              const holder = window as unknown as { __last: Element; __reached: boolean };
              holder.__last = el;
              holder.__reached = false;
              document.addEventListener(
                'focusin',
                event => {
                  if (event.target === holder.__last) holder.__reached = true;
                },
                true,
              );
              const label = el.closest('label');
              return {
                tag: el.tagName.toLowerCase(),
                text: ((label ?? el).textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 24),
              };
            });
            expect(last, 'the panel has a last focusable control').not.toBeNull();
            const walk = await walkFocusRings(page, WALK_CAP);
            const reached = await page.evaluate(() => (window as unknown as { __reached: boolean }).__reached);
            if (shotsDir !== '') {
              // The picture is of the AFFECTED control (the one the gate saw cut), reached by the real Tab from the top of the page, where the
              // browser leaves it: the last one of the tab's `shot` selector.
              const found = await page.evaluate(selector => {
                const all = [...document.querySelectorAll<HTMLElement>(selector)];
                const target = all.at(-1);
                if (target === undefined) return false;
                (window as unknown as { __shot: Element }).__shot = target;
                (document.activeElement as HTMLElement | null)?.blur();
                document.body.setAttribute('tabindex', '-1');
                document.body.focus();
                document.body.removeAttribute('tabindex');
                return true;
              }, tab.shot);
              expect(found, `the shot target ${tab.shot} exists`).toBe(true);
              for (let press = 0; press < WALK_CAP; press += 1) {
                await page.keyboard.press('Tab');
                if (
                  await page.evaluate(
                    () => document.activeElement === (window as unknown as { __shot: Element }).__shot,
                  )
                )
                  break;
              }
              await page.screenshot({ path: join(shotsDir, `${variant.name}-${scheme}-${tab.name}.png`) });
            }
            // A COMPLETE native traversal: the Tab order left the page (or came back to its start), it did not stop at a cap or a trap.
            expect(
              walk.ended === 'left-page' || walk.ended === 'wrapped',
              `walk ended by ${walk.ended} after ${walk.stops.length} stops`,
            ).toBe(true);
            expect(walk.stops.length).toBeGreaterThan(1);
            // The marked last control was visited by the keyboard (element identity), and its own stop is judged below with the rest.
            expect(reached, `the last control (${last?.tag} "${last?.text}") was visited`).toBe(true);
            // The exact stops the gate saw cut (Layout's chips, Voice's range, Warden's segmented radio) were measured, one by one.
            const own = walk.stops.filter(stop => tab.affected.test(stop.label));
            expect(own.length, `the affected stops of ${tab.name} were measured`).toBeGreaterThan(0);
            // Every stop's painted ring (the label's outline included, for a visually hidden radio) is inside every clipping ancestor.
            expect(walk.violations).toEqual([]);
            expect(own.flatMap(stop => stop.violations)).toEqual([]);
          }
        },
      );
    }
});
