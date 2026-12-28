/**
 * EACH STYLE KEEPS ROOM FOR WHAT IT PAINTS BEYOND A BOX, in a real browser over fake data (`fixtures/outer-room-scene.tsx`: the real
 * ferret list in the real drawer slot, 40 rows): the owner's "+ New ferret" button with its hard shadow no longer has its corner cut off
 * by the box around it (22 Dec 2026: "each theme needs to describe its own space").
 *
 *   - NOTHING CUT, IN EVERY STYLE: ONE page per width that only switches `data-style` and `data-mode`, through every style folder there
 *     is (a new style is in by being there), light and dark. For each: every painted control and panel's drawn extent (box + shadow +
 *     outline) is inside every ancestor that cuts it (`tests/support/browser/outer-room.ts`), at rest, under the pointer (the hover
 *     lift) and with the keyboard ring on the button. The unit test is the fast first look; this is what the button really draws.
 *   - NOTHING MOVED: in Studio the list's header, first row and button sit at the numbers they had BEFORE the room existed (measured on the
 *     train tip's CSS, written down below: not new CSS against new CSS), the scroller has no padding of its own, and a box with the class
 *     inside another one gets its own room once, never the outer box's inputs again.
 *
 * `FY_OUTER_ROOM_SHOTS_DIR=<dir>` keeps pictures there (`<width>-<style>-<scheme>-page.png` and the button close up at 3x as
 * `...-button.png`) for the styles named in `PICTURE_STYLES`.
 */
import { readdirSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { measureOuterRooms, settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(180_000);

const shotsDir = process.env.FY_OUTER_ROOM_SHOTS_DIR ?? '';
const scene = visualScene({ entry: 'fixtures/outer-room-scene.tsx', from: import.meta.dir });
const PROBES = { newFerret: '[data-ferret-new]', firstRow: '[data-sbar-session]', header: '.fy-sbar__filters' };
const PICTURE_STYLES = ['studio', 'paint', 'genz', 'neo', 'antiposh', 'pixel', 'neumorphism', 'lucid'];
/** Every style there is: one folder each. */
const STYLE_IDS = readdirSync(join(import.meta.dir, '../../../../../app/src/theme/packs/style'), {
  withFileTypes: true,
})
  .filter(entry => entry.isDirectory())
  .map(entry => entry.name)
  .sort();
/**
 * ONE call into the page per read (`measureOuterRooms`): it lets go of the focus, sets the style and the mode, waits the frames asked for,
 * and measures. The read is right because it FORCES the style calculation and the layout (`getComputedStyle`, `getBoundingClientRect`), with
 * the fades off (`transition: none`, below) so there is no fade to wait out: not because a frame passed. The frame waited BEFORE the read
 * comes before the new style is painted; it is a pause, not the proof. The pointer and the keys stay real: they are the point of the test.
 */
const readRooms = async (
  page: Parameters<typeof settled>[0],
  input: Parameters<typeof measureOuterRooms>[0],
): Promise<Awaited<ReturnType<typeof measureOuterRooms>>> => await page.evaluate(measureOuterRooms, input);
const readOne = async (
  page: Parameters<typeof settled>[0],
  input: Omit<Parameters<typeof measureOuterRooms>[0], 'rooms'>,
  room: Parameters<typeof measureOuterRooms>[0]['rooms'][number],
): Promise<Awaited<ReturnType<typeof measureOuterRooms>>[number]> => {
  const [read] = await readRooms(page, { ...input, rooms: [room] });
  if (read === undefined) throw new Error('the page answered no read');
  return read;
};
/**
 * CUTS WE KEEP, decided by the owner's lead (22 Dec 2026): Neumorphism's button draws its big soft `--shadow-md` under the pointer, a faint edge
 * wider than any room worth giving every list; named in the PR. Each entry is `<style> <mode> <state>`.
 */
const KNOWN_CUTS: readonly string[] = ['neumorphism light hover', 'neumorphism dark hover'];
const WIDTHS = [1_280, 390] as const;
/** The name under which a region's own control is read at rest (its box is where the real pointer goes). */
const CONTROL = 'control';
const scenePath = (width: number): string =>
  `/?style=studio&mode=light&rows=40&width=${width === 390 ? '390px' : '280px'}`;
/** The OPEN side pane of a ferret (the real `PanelSlot` in `fy-ferret-side`): its panel is a box that cuts, with a button and a panel at its edges. */
const panePath = (width: number): string =>
  `/?style=studio&mode=light&pane=1&width=${width === 390 ? '390px' : '400px'}`;
/** Wide: the drawer's list and the open pane in ONE page, so one switch of style judges both (the 30 s file gate). */
const bothPath = '/?style=studio&mode=light&rows=40&width=280px&pane=both';
interface Region {
  /** Prefixes a cut's key: the list's own pins (`KNOWN_CUTS`) have none. */
  readonly name: string;
  readonly root: string;
  /** The control hovered and keyboard-focused. */
  readonly probe: string;
  /** The drawer's list: its position probes and its scroller are judged. */
  readonly list: boolean;
}
const LIST: Region = { name: '', root: '[data-drawer-box]', probe: '[data-ferret-new]', list: true };
const PANE: Region = { name: 'pane ', root: '[data-pane-box]', probe: '[data-pane-btn]', list: false };
/** The pages judged by the all-styles check, and the regions of each. Narrow, the pane is a page of its own (the phone's CSS rule), at rest. */
const pagesFor = (width: number): readonly { path: string; regions: readonly Region[]; restOnly: boolean }[] =>
  width === 390
    ? [
        { path: scenePath(390), regions: [LIST], restOnly: false },
        { path: panePath(390), regions: [PANE], restOnly: true },
      ]
    : [{ path: bothPath, regions: [LIST, PANE], restOnly: false }];

/** Studio on the train tip's CSS, before this change (x, y, width, height), measured in this scene on a test server, 22 Dec 2026. */
const STUDIO_BEFORE: Readonly<Record<number, Readonly<Record<string, readonly number[]>>>> = {
  1_280: { header: [4, 9, 271, 32], firstRow: [4, 65, 271, 28], newFerret: [4, 704, 271, 28] },
  390: { header: [4, 9, 381, 32], firstRow: [4, 65, 381, 44], newFerret: [4, 736, 381, 44] },
};

describe('a style keeps the room for its shadows and focus ring inside the boxes that cut', () => {
  for (const width of WIDTHS) {
    it.concurrent(`all ${STYLE_IDS.length} styles at ${width}, light and dark: "+ New ferret" and the list are not cut (rest, hover, keyboard)`, () =>
      scene.open({ width, scheme: 'light' }, async (page, run) => {
        const problems: string[] = [];
        const cuts = new Map<string, string[]>();
        const cut = (key: string, detail: string): void => void cuts.set(key, [...(cuts.get(key) ?? []), detail]);
        let judged = 0;
        for (const target of pagesFor(width)) {
          await run.goto(target.path);
          for (const region of target.regions) await page.waitForSelector(region.probe);
          await settled(page);
          // The end state is what is judged: with the fades off, 36 styles and modes take seconds, not half a minute (the 30 s file gate).
          await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; }' });
          expect(STYLE_IDS.length, 'the style folders were read').toBeGreaterThanOrEqual(18);
          for (const mode of ['light', 'dark'] as const)
            for (const style of STYLE_IDS) {
              // The style and the mode are set and EVERY region of the page is read at rest in this one call.
              const rests = await readRooms(page, {
                blur: true,
                set: { style, mode },
                frames: 1,
                rooms: target.regions.map(region => ({
                  root: region.root,
                  probes: { ...(region.list ? PROBES : {}), [CONTROL]: region.probe },
                  ...(region.list ? { padding: '.fy-sbar__list' } : {}),
                })),
              });
              for (const [index, region] of target.regions.entries()) {
                const at = `${region.name}${style} ${mode}`;
                const rest = rests[index];
                if (rest === undefined) throw new Error('the page answered no read');
                const keep = (state: string, got: typeof rest): void => {
                  for (const miss of got.misses)
                    cut(`${at} ${state}`, `${miss.what} cut ${miss.by}px ${miss.side} by ${miss.cutter}`);
                  if (state === 'rest' && got.sidewaysScroll) problems.push(`${at}: the page scrolls sideways`);
                };
                judged += rest.judged;
                keep('rest', rest);
                if (region.list) {
                  const padding = rest.padding;
                  if (padding === null) problems.push(`${at}: the list scroller was not found`);
                  else if (padding[0] !== '0px' || padding[1] !== '0px')
                    problems.push(`${at}: the list scroller has padding ${padding.join(' / ')}`);
                }
                if (shotsDir !== '' && PICTURE_STYLES.includes(style)) {
                  // A picture shows the control at rest: the keyboard ring of the region read before it is let go first.
                  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
                  await mkdir(shotsDir, { recursive: true });
                  const box = await page.locator(region.probe).boundingBox();
                  if (region.list)
                    await page.screenshot({ path: join(shotsDir, `${width}-${style}-${mode}-page.png`) });
                  else if (box !== null)
                    await page.screenshot({ path: join(shotsDir, `${width}-${style}-${mode}-pane.png`) });
                  if (box !== null && region.list) {
                    const x = Math.max(0, box.x - 12);
                    const y = Math.max(0, box.y - 12);
                    await page.screenshot({
                      path: join(shotsDir, `${width}-${style}-${mode}-button.png`),
                      clip: {
                        x,
                        y,
                        width: Math.min(width - x, box.width + 28),
                        height: Math.min((page.viewportSize()?.height ?? 800) - y, box.height + 28),
                      },
                    });
                  }
                }
                if (target.restOnly) continue;
                const room = { root: region.root, probes: {} };
                // Under the pointer: the real mouse goes to the middle of the control (where the rest read found it; Playwright's own hover
                // would wait three frames for the box to hold still), then one frame and the read, which also says whether the pointer IS over the
                // control (the previous region's ring is let go). A control out of the viewport is hovered by Playwright, which scrolls to it.
                const control = rest.probes[CONTROL];
                const view = page.viewportSize();
                const x = control === null || control === undefined ? -1 : control.x + control.width / 2;
                const y = control === null || control === undefined ? -1 : control.y + control.height / 2;
                if (view !== null && x >= 0 && y >= 0 && x <= view.width && y <= view.height)
                  await page.mouse.move(x, y);
                else await page.hover(region.probe);
                const hovered = await readOne(
                  page,
                  { blur: true, frames: 1 },
                  { ...room, holds: { selector: region.probe, pseudo: ':hover' } },
                );
                if (hovered.held !== true) problems.push(`${at} hover: the pointer is not over the control`);
                keep('hover', hovered);
                // With the keyboard ring: the pointer leaves, and the real keys put the focus on the control the way a person does.
                await page.mouse.move(0, 0);
                await page.focus(region.probe);
                await page.keyboard.press('Shift+Tab');
                await page.keyboard.press('Tab');
                const ringed = await readOne(
                  page,
                  { frames: 1 },
                  { ...room, holds: { selector: region.probe, pseudo: ':focus-visible' } },
                );
                if (ringed.held !== true) problems.push(`${at} keyboard: the ring is not on the control`);
                keep('keyboard', ringed);
              }
            }
        }
        expect(judged, 'a page that judged no painted box proved nothing').toBeGreaterThan(0);
        // A cut nobody pinned fails, and so does a pin whose cut is gone: the ledger neither grows silently nor goes stale.
        for (const [key, details] of cuts)
          if (!KNOWN_CUTS.includes(key)) problems.push(...details.map(detail => `${key}: ${detail}`));
        for (const key of KNOWN_CUTS)
          if (!cuts.has(key))
            problems.push(`${key}: pinned as a known cut, but nothing is cut any more: delete the pin`);
        expect(problems).toEqual([]);
        expect(run.errors).toEqual([]);
      }));

    it.concurrent(`Studio at ${width}: nothing moved against the train tip, and a nested box gets its own room once`, () =>
      scene.open({ width, scheme: 'light' }, async (page, run) => {
        await run.goto(scenePath(width));
        await page.waitForSelector('[data-ferret-new]');
        await settled(page);
        const read = await readOne(page, {}, { root: '[data-drawer-box]', probes: PROBES });
        expect(read.sidewaysScroll).toBe(false);
        const now: Record<string, readonly number[]> = {};
        for (const [name, box] of Object.entries(read.probes))
          now[name] = box === null ? [] : [box.x, box.y, box.width, box.height];
        expect(now, 'the same x, y, width and height as on the train tip, before the room existed').toEqual(
          STUDIO_BEFORE[width] as Record<string, readonly number[]>,
        );
        // A box carrying the class inside another one: the outer box's own inputs are not inherited (@property, inherits: false).
        const nested = await page.evaluate(() => {
          const outer = document.createElement('div');
          outer.className = 'fy-outer-room';
          outer.style.cssText = '--room-pad: 10px; --room-bleed: 0; --room-margin-top: 7px; overflow: auto;';
          const inner = document.createElement('div');
          inner.className = 'fy-outer-room';
          inner.style.overflow = 'auto';
          outer.append(inner);
          document.body.append(outer);
          const style = getComputedStyle(inner);
          const out = {
            padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft],
            margin: [style.marginTop, style.marginRight, style.marginBottom, style.marginLeft],
          };
          outer.remove();
          return out;
        });
        expect(nested, "Studio's room is 4px on every side, once").toEqual({
          padding: ['4px', '4px', '4px', '4px'],
          margin: ['-4px', '-4px', '-4px', '-4px'],
        });
        expect(run.errors).toEqual([]);
      }));
  }
});
