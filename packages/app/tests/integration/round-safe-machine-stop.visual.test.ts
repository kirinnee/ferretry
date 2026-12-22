/**
 * THE FULL-PAGE "CANNOT USE THIS MACHINE" SCREENS ARE ROUND-SAFE (owner ask &B210, 2026-11-25). These pages replaced the
 * device-refused banner on the daemons page, so they are held to the same geometric rule (`tests/support/browser/round-safe.ts`):
 * no content leaves the inner rounded rectangle of the box it sits in, at a phone (390) and a desktop (1440), light and dark, in
 * the default look and the two roundest, in every end state (`fixtures/machine-stop-scene.tsx`).
 * Set `FY_ROUND_SAFE_SHOTS_DIR` to keep `<look>-<viewport>-<scheme>-<state>.png`.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { cells, describeRoundMisses, roundSafeMisses, settled, visualScene } from '../support/browser/index.ts';

setDefaultTimeout(60_000);

const scene = visualScene({ entry: 'fixtures/machine-stop-scene.tsx', from: import.meta.dir, shots: 'ROUND_SAFE' });

// The sample takes the first phone-light and the first desktop-dark row: the two roundest looks lead, one each.
const LOOKS = ['genz', 'neumorphism', 'studio'] as const;
const VIEWPORTS = [
  { name: '390', width: 390, height: 844 },
  { name: '1440', width: 1_440, height: 900 },
] as const;
const MATRIX = LOOKS.flatMap(style =>
  VIEWPORTS.flatMap(viewport =>
    (['light', 'dark'] as const).map(scheme => ({
      ...viewport,
      style,
      scheme,
      name: `${style} ${viewport.name} ${scheme}`,
    })),
  ),
);
const ordered = [
  MATRIX.find(row => row.style === 'genz' && row.width === 390 && row.scheme === 'light'),
  MATRIX.find(row => row.style === 'neumorphism' && row.width === 1_440 && row.scheme === 'dark'),
  ...MATRIX,
].filter(
  (row, at, all): row is (typeof MATRIX)[number] =>
    row !== undefined && all.findIndex(other => other?.name === row.name) === at,
);
const STATES = [
  'refused',
  'replaced',
  'turned-away',
  'no-key',
  'unreadable',
  'needs-update',
  'needs-reload',
  'not-paired',
  'no-key-other',
  'not-paired-other',
] as const;

for (const cell of cells(ordered, { sample: ['style'] }))
  describe(`machine-stop ${cell.name}`, () => {
    // One page for the cell: the state is read when the scene loads, so each state loads on it (the context is not rebuilt).
    const live = scene.page(cell, { context: { reducedMotion: 'reduce' } });
    for (const state of STATES)
      it.serial(`${state}: no content leaves the inner rounded rectangle of its box`, async () => {
        const { page, run } = await live.get();
        await run.goto(`/d/ws?theme=studio-${cell.scheme}&style=${cell.style}&state=${state}`);
        await page.waitForSelector('[data-machine-stop]', { timeout: 15_000 });
        await settled(page);
        await run.shot(page, `${cell.style}-${cell.name.split(' ')[1]}-${cell.scheme}-${state}`, { fullPage: true });
        const misses = await roundSafeMisses(page);
        expect(misses, `\n${describeRoundMisses(misses)}`).toEqual([]);
      });
  });
