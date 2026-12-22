/**
 * C-80b: THE "PAIR AGAIN" OFFER, in a real browser over fake data, at phone (390) and desktop (1440), light and dark, in
 * the default look and the roundest two. Two places draw it:
 *
 * - `card`: a relay-only machine's Connection card after a long outage (`fixtures/pair-again-card-scene.tsx`).
 * - `stop`: the same offer above the machine's stop page, for a machine whose plugin list cannot be read when the app
 *   opens (`fixtures/pair-again-stop-scene.tsx`, the real App and ShellRuntime).
 *
 * The default run samples the grid: phone-light in the roundest look and desktop-dark in the next; `FY_VISUAL_GRID=full`
 * runs every width, scheme and look. Both places always run.
 *
 * Set `FY_PAIR_AGAIN_SHOTS_DIR` to keep the pictures.
 */
import { expect, setDefaultTimeout, test } from 'bun:test';
import { cells, roundSafeMisses, settled, visualScene } from '@ferretry/app/testing/browser';

setDefaultTimeout(60_000);

const SCENES = [
  {
    name: 'card',
    scene: visualScene({
      entry: 'fixtures/pair-again-card-scene.tsx',
      from: import.meta.dir,
      shots: 'PAIR_AGAIN',
      context: { reducedMotion: 'reduce' },
    }),
  },
  {
    name: 'stop',
    scene: visualScene({
      entry: 'fixtures/pair-again-stop-scene.tsx',
      from: import.meta.dir,
      shots: 'PAIR_AGAIN',
      context: { reducedMotion: 'reduce' },
    }),
  },
] as const;

/** Every look at every width and scheme. The riskiest looks come first: the sample takes the first phone-light and the first desktop-dark row. */
const GRID = [
  { style: 'genz', width: 390, height: 844, scheme: 'light' },
  { style: 'neumorphism', width: 1440, height: 900, scheme: 'dark' },
  ...['genz', 'neumorphism', 'studio'].flatMap(style =>
    [390, 1440].flatMap(width =>
      (['light', 'dark'] as const).map(scheme => ({ style, width, height: width === 390 ? 844 : 900, scheme })),
    ),
  ),
].filter(
  (row, at, rows) =>
    rows.findIndex(other => other.style === row.style && other.width === row.width && other.scheme === row.scheme) ===
    at,
);

for (const { name, scene } of SCENES) {
  // The look is the one thing the sample may drop; every row of a width and scheme is the same state.
  const CELLS = cells(GRID, { sample: ['style'] });
  const live = new Map(GRID.map(cell => [`${cell.width}-${cell.scheme}`, scene.page(cell)]));
  for (const { style, width, scheme } of CELLS)
    test(`C-80b Pair again ${name}: ${style} ${width} ${scheme}`, async () => {
      const { page, run } = await (live.get(`${width}-${scheme}`) as ReturnType<typeof scene.page>).get();
      await run.goto(`/?theme=studio-${scheme}&style=${style}`);
      await page.addStyleTag({ content: 'html, body, #root { height: 100%; margin: 0; }' });
      await page.waitForSelector('[data-pair-again]');
      await settled(page);
      expect(await page.locator('[data-pair-again]').innerText()).toContain(
        'If Ferretry was reinstalled there, pair again.',
      );
      if (name === 'stop') expect(await page.locator('[data-machine-stop]').count()).toBe(1);
      const button = page.locator('[data-pair-again-button]');
      expect(await button.innerText()).toBe('Pair again');
      expect((await button.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
      expect(await roundSafeMisses(page)).toEqual([]);
      await run.shot(page, `${name === 'card' ? '' : 'stop-'}${style}-${width}-${scheme}`, { fullPage: true });
    }, 30_000);
}
