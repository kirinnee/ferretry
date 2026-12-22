/**
 * "BRING YOUR SETUP OVER?" IN A REAL BROWSER: the real page in the app's own step frame over a fixed fake machine
 * (`fixtures/your-setup-scene.tsx`), at 390 / 768 / 1440 / 1860, light and dark, in every style x its default palette (the default run
 * samples one phone-light and one desktop-dark cell; `FY_VISUAL_GRID=full` runs every one), for the
 * three states the design names: one tool, two tools, and Choose open. Each look runs:
 *
 *   - the block is centred (0.40 above / below) and the actions sit 32px under it, when the page fits;
 *   - no sideways overflow;
 *   - text contrast >= 4.5:1 (a LOUD style's contrast is a warning, `StyleEntry.loud`) and the keyboard focus ring on every stop;
 *   - ONE primary (the footer's Next): the page draws no button of its own;
 *   - every choice row is at least 44px tall.
 *
 * `FY_YOUR_SETUP_REPORT=<file>` writes the pass/fail table (markdown); `FY_YOUR_SETUP_SHOTS_DIR=<dir>` keeps one PNG per style
 * (390 dark and 1440 light) for each state.
 */
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { STYLES } from '@ferretry/app';
import {
  actionsAttached,
  blockCentred,
  cells,
  onePrimary,
  settled,
  textContrast,
  visualScene,
  walkFocusRings,
} from '@ferretry/app/testing/browser';
import type { Page } from 'playwright-core';
import { setLook } from '../support/live-look.ts';

setDefaultTimeout(180_000);

const reportFile = process.env.FY_YOUR_SETUP_REPORT ?? '';
const scene = visualScene({ entry: 'fixtures/your-setup-scene.tsx', from: import.meta.dir, shots: 'YOUR_SETUP' });

const STATES = [
  { state: 'one-tool', scene: 'one', choose: false },
  { state: 'two-tools', scene: 'two', choose: false },
  { state: 'choose-open', scene: 'one', choose: true },
] as const;
type State = (typeof STATES)[number];

interface Row {
  readonly style: string;
  readonly mode: string;
  readonly width: number;
  readonly state: string;
  readonly fails: readonly string[];
  readonly warns: readonly string[];
}
const rows: Row[] = [];

const measureLook = async (
  tab: Page,
  style: string,
  palette: string,
  mode: 'light' | 'dark',
  width: number,
  entry: State,
  loud: boolean,
): Promise<Row> => {
  // The look is attributes on <html> (the scene reads them once, at boot): change them on the live page, no reload.
  await setLook(tab, style, palette);
  // The frame holds the block's top once the page has stood at one height for 400 ms (it centres while content still arrives), so a
  // look with another height would read "centred 0.443" from the top the last look left. A window `resize` is the frame's own way
  // to let go of a held top (the sign-in rig does the same): the page then centres afresh, as it does on a first load.
  await tab.evaluate(() => window.dispatchEvent(new Event('resize')));
  await settled(tab);
  const fails: string[] = [];
  const warns: string[] = [];
  const tools = await tab.locator('[data-your-setup-tool]').count();
  if (tools !== (entry.scene === 'two' ? 2 : 1)) fails.push(`${tools} tool lists`);
  const centre = await blockCentred(tab);
  if (!centre.overflows) {
    if (Math.abs(centre.share - 0.4) > 0.02) fails.push(`centred ${centre.share.toFixed(3)}`);
    if (Math.abs(centre.offset) > 2) fails.push(`offset ${centre.offset.toFixed(1)}`);
    const attached = await actionsAttached(tab);
    if (Math.abs(attached.gap - 32) > 2) fails.push(`actions gap ${attached.gap.toFixed(1)}`);
  }
  const overflow = await tab.evaluate(() => {
    const scroller = (document.querySelector('[data-scroller]') ?? document.documentElement) as HTMLElement;
    return Math.max(
      document.documentElement.scrollWidth - document.documentElement.clientWidth,
      scroller.scrollWidth - scroller.clientWidth,
    );
  });
  if (overflow > 0) fails.push(`sideways overflow ${overflow}px`);
  const primary = await onePrimary(tab);
  if (primary.count !== 1) fails.push(`primaries ${primary.count}`);
  const ownButtons = await tab.locator('[data-your-setup] button').count();
  if (ownButtons > 0) fails.push(`the page draws ${ownButtons} button(s) of its own`);
  const shortRows = await tab.evaluate(
    () =>
      [...document.querySelectorAll('[data-your-setup-tool] .fy-cl__row')].filter(
        row => row.getBoundingClientRect().height < 44,
      ).length,
  );
  if (shortRows > 0) fails.push(`${shortRows} choice rows under 44px`);
  const text = await textContrast(tab, { within: '[data-step-page]', floor: 4.5 });
  if (text.checked < 4) fails.push(`contrast measured only ${text.checked} text runs`);
  for (const line of text.failures) (loud ? warns : fails).push(`contrast ${line}`);
  const walk = await walkFocusRings(tab);
  for (const stop of walk.stops) if (!stop.painted) fails.push(`no focus ring on ${stop.label}`);
  for (const line of walk.violations) fails.push(`focus ring clipped: ${line}`);
  if (walk.stops.length < 2) fails.push(`the keyboard reached ${walk.stops.length} controls`);
  return { style, mode, width, state: entry.state, fails, warns };
};

/**
 * One row per look x width x scheme. The sample (`cells`) takes the FIRST phone-light and the FIRST desktop-dark row, so the two
 * roundest looks lead, one each (Gen Z: pill controls; Neumorphism: widest radii and padding); the nightly grid runs every look.
 */
const WIDTHS = [390, 768, 1_440, 1_860] as const;
const LOOKS = [
  { style: 'genz', phone: 'light' },
  { style: 'neumorphism', phone: 'dark' },
];
const ROWS = [
  ...LOOKS.flatMap(({ style, phone }) => {
    const entry = STYLES.find(candidate => candidate.id === style);
    return entry === undefined
      ? []
      : [
          { look: entry, width: 390, mode: phone },
          { look: entry, width: 1_440, mode: phone === 'light' ? 'dark' : 'light' },
        ];
  }),
  ...STYLES.flatMap(entry =>
    WIDTHS.flatMap(width => (['light', 'dark'] as const).map(mode => ({ look: entry, width, mode }))),
  ),
] as readonly { readonly look: (typeof STYLES)[number]; readonly width: number; readonly mode: 'light' | 'dark' }[];

/** The sampled rows grouped back into one page per width x scheme, each walking its looks on that live page. */
const groups = (): readonly {
  readonly width: number;
  readonly mode: 'light' | 'dark';
  readonly looks: readonly (typeof STYLES)[number][];
}[] => {
  const out: { width: number; mode: 'light' | 'dark'; looks: (typeof STYLES)[number][] }[] = [];
  for (const row of cells(ROWS, { sample: ['look'] })) {
    const found = out.find(group => group.width === row.width && group.mode === row.mode);
    if (found === undefined) out.push({ width: row.width, mode: row.mode, looks: [row.look] });
    else if (!found.looks.includes(row.look)) found.looks.push(row.look);
  }
  return out;
};

describe('Bring your setup over?: width x scheme x one tool, two tools, Choose open, across the looks', () => {
  for (const { width, mode, looks } of groups())
    for (const entry of STATES)
      it(`${width}-${mode}: ${entry.state} in ${looks.length} style(s)`, () =>
        scene.open({ width, scheme: mode }, async (tab, run) => {
          await run.goto(`/?scene=${entry.scene}&mode=${mode}`);
          await tab.waitForSelector('[data-your-setup-tool]');
          if (entry.choose) {
            await tab.locator('[data-your-setup-tool] [data-choice="choose"]').first().click();
            await tab.waitForSelector('[data-found-list]');
          }
          const failed: string[] = [];
          for (const style of looks) {
            const row = await measureLook(tab, style.id, style.defaultPalette, mode, width, entry, style.loud === true);
            rows.push(row);
            if (row.fails.length > 0) failed.push(`${style.id}: ${row.fails.join('; ')}`);
            if ((width === 390 && mode === 'dark') || (width === 1_440 && mode === 'light'))
              await run.shot(tab, `${entry.state}-${style.id}-${width}-${mode}`);
          }
          expect(failed.join('\n'), 'looks that failed a hard check').toBe('');
        }));
});

afterAll(async () => {
  if (reportFile === '') return;
  const failed = rows.filter(row => row.fails.length > 0);
  const lines = [
    '| width | mode | state | looks | hard fails | warnings |',
    '| --- | --- | --- | --- | --- | --- |',
    ...[...new Set(rows.map(row => `${row.width}|${row.mode}|${row.state}`))].map(key => {
      const [width, mode, state] = key.split('|');
      const group = rows.filter(row => `${row.width}|${row.mode}|${row.state}` === key);
      const bad = group.filter(row => row.fails.length > 0).length;
      const soft = group.filter(row => row.warns.length > 0).length;
      return `| ${width} | ${mode} | ${state} | ${group.length} | ${bad === 0 ? 'PASS (0)' : `FAIL (${bad})`} | ${soft} |`;
    }),
    '',
    `${rows.length} looks, ${failed.length} hard fails.`,
    ...failed.map(row => `- ${row.width} ${row.mode} ${row.state} ${row.style}: ${row.fails.join('; ')}`),
  ];
  await writeFile(reportFile, `${lines.join('\n')}\n`);
});
