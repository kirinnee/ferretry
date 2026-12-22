/**
 * THE CLOSING PAGE'S "SET FOR YOU" LIST AND THE GITHUB OFFER (onboarding O6a) in a real browser over fake data
 * (`fixtures/end-page-scene.tsx`, `?case=defaults`: the REAL `EndPage` in the REAL `StepPageFrame`).
 *
 * Every style x its default palette x light + dark, at 390 / 768 / 1440 / 1860. Each look runs: no sideways overflow, ONE primary,
 * the list is there with Permissions FIRST and a Change link on every row (a 44px-tall target that stays inside the screen), one row
 * left for later says "Set up", the GitHub offer is drawn once, text contrast >= 4.5:1 (a LOUD style's contrast is a warning), and the
 * keyboard focus ring on every stop. Then every palette on one style at 390 and 1440.
 *
 * `FY_END_DEFAULTS_REPORT=<file>` writes the pass/fail table (markdown); `FY_END_DEFAULTS_SHOTS_DIR=<dir>` keeps one PNG per style
 * (390 dark and 1440 light, and studio in every width).
 */
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import type { Page } from 'playwright-core';
import { PALETTES, STYLES } from '@ferretry/app';
import { cells, onePrimary, settled, textContrast, visualScene, walkFocusRings } from '@ferretry/app/testing/browser';
import { setLook } from '../support/live-look.ts';

setDefaultTimeout(240_000);

const reportFile = process.env.FY_END_DEFAULTS_REPORT ?? '';
// Reduced motion is behaviour, not grid: every cell keeps it. The page has no first-paint or stored-choice case here.
const scene = visualScene({
  entry: 'fixtures/end-page-scene.tsx',
  from: import.meta.dir,
  shots: 'END_DEFAULTS',
  context: { reducedMotion: 'reduce' },
});

interface Row {
  readonly style: string;
  readonly palette: string;
  readonly mode: 'light' | 'dark';
  readonly width: number;
  readonly fails: readonly string[];
  readonly warns: readonly string[];
}
const rows: Row[] = [];

afterAll(async () => {
  if (reportFile === '' || rows.length === 0) return;
  const table = [
    '| style | palette | mode | width | result |',
    '| --- | --- | --- | --- | --- |',
    ...rows.map(
      row =>
        `| ${row.style} | ${row.palette} | ${row.mode} | ${row.width} | ${
          row.fails.length > 0
            ? `FAIL: ${row.fails.join('; ')}`
            : row.warns.length > 0
              ? `warn (loud): ${row.warns.length} contrast`
              : 'pass'
        } |`,
    ),
  ];
  await writeFile(reportFile, `${table.join('\n')}\n`);
});

const WIDTHS = [390, 768, 1_440, 1_860] as const;
const MODES = ['light', 'dark'] as const;

/** One look through every hard and soft check, on the live page. `shoot` keeps the picture of the whole page when it is given. */
const measureLook = async (
  tab: Page,
  width: number,
  style: string,
  palette: string,
  mode: 'light' | 'dark',
  loud: boolean,
  shoot?: () => Promise<void>,
): Promise<Row> => {
  // The look is attributes on <html>: change them on the live page (settled() waits out the repaint and the fonts), no reload.
  await setLook(tab, style, palette);
  await settled(tab);
  const fails: string[] = [];
  const warns: string[] = [];
  const titleTop = await tab.evaluate(
    () => document.querySelector('.fy-spf__title')?.getBoundingClientRect().top ?? -1,
  );
  if (titleTop < 0) fails.push(`the heading starts ${Math.round(-titleTop)}px above the top of the screen`);
  if (shoot !== undefined) {
    // The picture is of the WHOLE page: the window is made as tall as the page for one shot (the page scrolls inside the frame, so a
    // full-page capture cannot see past the first screen), then put back.
    const page = await tab.evaluate(() =>
      Math.max(...[...document.querySelectorAll<HTMLElement>('*')].map(node => node.scrollHeight)),
    );
    const before = tab.viewportSize();
    await tab.setViewportSize({ width, height: Math.min(Math.max(page, 800), 3_000) });
    await settled(tab);
    await shoot();
    if (before !== null) await tab.setViewportSize(before);
    await settled(tab);
  }
  const overflow = await tab.evaluate(() =>
    Math.max(
      document.documentElement.scrollWidth - document.documentElement.clientWidth,
      document.body.scrollWidth - document.body.clientWidth,
      ...[...document.querySelectorAll<HTMLElement>('[data-flow-end] *')].map(
        node => node.getBoundingClientRect().right - document.documentElement.clientWidth,
      ),
    ),
  );
  if (overflow > 0.5) fails.push(`sideways overflow ${Math.round(overflow)}px`);
  const primaries = await onePrimary(tab);
  if (primaries.count !== 1) fails.push(`${primaries.count} primaries (${primaries.labels.join(', ')})`);

  const page = await tab.evaluate(() => ({
    keys: [...document.querySelectorAll('[data-defaults-row]')].map(row => row.getAttribute('data-defaults-row') ?? ''),
    states: [...document.querySelectorAll('[data-defaults-row]')].map(
      row => row.getAttribute('data-defaults-state') ?? '',
    ),
    links: [...document.querySelectorAll<HTMLElement>('[data-defaults-change]')].map(link => {
      const box = link.getBoundingClientRect();
      return {
        key: link.getAttribute('data-defaults-change') ?? '',
        height: Math.round(box.height),
        href: link.getAttribute('href') ?? '',
      };
    }),
    offers: document.querySelectorAll('[data-flow-end-offer="github"]').length,
    heading: document.querySelector('.fy-spf__title')?.textContent ?? '',
  }));
  if (page.keys[0] !== 'onboarding.permissions') fails.push(`the list starts with ${page.keys[0]}, not permissions`);
  if (page.keys.length !== 8) fails.push(`${page.keys.length} rows, not 8`);
  if (page.links.length !== page.keys.length) fails.push('a row has no Change link');
  for (const link of page.links) {
    if (link.height < 44) fails.push(`${link.key} link is ${link.height}px tall`);
    if (!link.href.startsWith('/d/studio-mac/settings')) fails.push(`${link.key} links to ${link.href}`);
  }
  if (page.states.filter(state => state === 'later').length !== 1) fails.push('one row should be left for later');
  if (page.offers !== 1) fails.push(`${page.offers} GitHub offers`);

  const text = await textContrast(tab, { within: '[data-flow-end]', floor: 4.5 });
  if (text.checked < 5) fails.push(`contrast measured only ${text.checked} text runs`);
  for (const line of text.failures) (loud ? warns : fails).push(`contrast ${line}`);
  const walk = await walkFocusRings(tab);
  for (const stop of walk.stops) if (!stop.painted) fails.push(`no focus ring on ${stop.label}`);
  for (const line of walk.violations) fails.push(`focus ring clipped: ${line}`);
  if (walk.stops.length < 1) fails.push(`the keyboard reached ${walk.stops.length} controls`);
  return { style, palette, mode, width, fails, warns };
};

/**
 * One row per look x width x scheme. The sample takes the first phone-light and the first desktop-dark row, so the roundest looks
 * lead (Gen Z, then Neumorphism: the widest radii and padding); the nightly grid (FY_VISUAL_GRID=full) runs every look.
 */
const LEAD = ['genz', 'neumorphism'] as const;
const LOOK_ROWS = [
  { look: STYLES.find(entry => entry.id === LEAD[0]), width: 390, mode: 'light' },
  { look: STYLES.find(entry => entry.id === LEAD[1]), width: 1_440, mode: 'dark' },
  ...STYLES.flatMap(entry => WIDTHS.flatMap(width => MODES.map(mode => ({ look: entry, width, mode })))),
].filter(row => row.look !== undefined) as readonly {
  readonly look: (typeof STYLES)[number];
  readonly width: number;
  readonly mode: 'light' | 'dark';
}[];

/** The sampled rows grouped into one page per width x scheme, each walking its looks on that live page. */
const pages = (): readonly { width: number; mode: 'light' | 'dark'; looks: (typeof STYLES)[number][] }[] => {
  const out: { width: number; mode: 'light' | 'dark'; looks: (typeof STYLES)[number][] }[] = [];
  for (const row of cells(LOOK_ROWS, { sample: ['look'] })) {
    const found = out.find(group => group.width === row.width && group.mode === row.mode);
    if (found === undefined) out.push({ width: row.width, mode: row.mode, looks: [row.look] });
    else if (!found.looks.includes(row.look)) found.looks.push(row.look);
  }
  return out;
};

describe('O6a: the closing page lists the defaults, in every style, light and dark, at four widths', () => {
  for (const { width, mode, looks } of pages())
    it(`${width}-${mode}: ${looks.length} style(s)`, () =>
      scene.open({ width, scheme: mode }, async (tab, run) => {
        await run.goto(`/?case=defaults&mode=${mode}&motion=reduced`);
        await tab.waitForSelector('[data-defaults-row]');
        const failed: string[] = [];
        for (const entry of looks) {
          const keep =
            (width === 390 && mode === 'dark') || (width === 1_440 && mode === 'light') || entry.id === 'studio';
          const row = await measureLook(
            tab,
            width,
            entry.id,
            entry.defaultPalette,
            mode,
            entry.loud === true,
            keep ? async () => run.shot(tab, `defaults-${entry.id}-${width}-${mode}`) : undefined,
          );
          rows.push(row);
          if (row.fails.length > 0) failed.push(`${entry.id}: ${row.fails.join('; ')}`);
        }
        expect(failed.join('\n'), 'looks that failed a hard check').toBe('');
      }));
});

describe('O6a: every palette on one style', () => {
  // Studio first for the sample; palettes are the looks here, so a cell is one width x scheme and walks every palette (a palette is
  // cheap on a live page, and the palette sweep is the point of the case).
  for (const { width, mode } of cells(([390, 1_440] as const).flatMap(width => MODES.map(mode => ({ width, mode })))))
    it(`${width}-${mode}: ${PALETTES.length} palettes of studio`, () =>
      scene.open({ width, scheme: mode }, async (tab, run) => {
        await run.goto(`/?case=defaults&mode=${mode}&motion=reduced`);
        await tab.waitForSelector('[data-defaults-row]');
        const failed: string[] = [];
        for (const palette of PALETTES) {
          const row = await measureLook(tab, width, 'studio', palette.id, mode, false);
          rows.push(row);
          if (row.fails.length > 0) failed.push(`${palette.id}: ${row.fails.join('; ')}`);
        }
        expect(failed.join('\n'), 'palettes that failed a hard check').toBe('');
      }));
});
