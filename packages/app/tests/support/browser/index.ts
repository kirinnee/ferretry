/**
 * Real-browser test support for every app half's integration tier, ported from today's PWA
 * (`packages/pwa/tests/integration/support`). ONE module for every plugin, because `sharedChromium` must be one
 * Chromium per test process (see `chromium.ts`): a copy per plugin would bring back the first-launch race.
 */
export { sharedChromium } from './chromium.ts';
export { gate } from './overlap.ts';
export { describeRoundMisses, roundSafeMisses } from './round-safe.ts';
export { type ReleaseKey, releaseKey, run, type SignedReleaseOptions, signedRelease } from './signed-release.ts';
export { type WaitForOptions, waitFor } from './wait-for.ts';

/** The scene builder a visual test spawns as a child (`build-scene.ts` says why it is a child, never in-process). */
export const sceneBuilder: string = new URL('./build-scene.ts', import.meta.url).pathname;

const sceneServer: string = new URL('./serve-scene.ts', import.meta.url).pathname;

/**
 * The command that starts the real-app scene server (`serve-scene.ts` says why it is a child, what it serves and why `--smol` is
 * a memory budget it refuses to start without). A test does not spawn it: `sceneOrigin(entry)` / `visualScene({ server: true })`
 * share ONE per process. With an `entry` the child draws it at once and prints its origin first (the old way, one server per file).
 */
export const sceneServerCommand = (entry?: string): string[] => [
  process.execPath,
  '--smol',
  sceneServer,
  ...(entry === undefined ? [] : ['--entry', entry]),
];

export { textContrast } from './colour.ts';

export { type FocusStop, type FocusWalk, walkFocusRings } from './focus-ring.ts';
export { onePrimary } from './one-primary.ts';
export { actionsAttached, blockCentred } from './stepper-layout.ts';
export { NEXT_SPINNER_LOG, type NextSpinnerRun } from './next-spinner-log.ts';
export { sceneOrigin } from './scene-server.ts';
export { type CellLike, cells, fullGrid } from './visual-cells.ts';
export {
  type LivePage,
  settled,
  type SettledOptions,
  type VisualRun,
  type VisualScene,
  type VisualSceneOptions,
  visualScene,
} from './visual-scene.ts';
