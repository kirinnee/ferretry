/**
 * A PRIVATE COPY OF THE ANIMATION ENGINE'S DOOR, for a test that has to load it.
 *
 * `animation-engine.ts` keeps "has the engine arrived" in a module variable that only ever goes one way, and `bun test`
 * runs every unit file in ONE process, in an order Bun chooses. A file that loaded the process-wide module left it
 * loaded for every file after it, and `animation-engine.test.tsx`'s "not here at first" read a module somebody else
 * had already filled. A test that needs the engine HERE loads its own instance (a query string is a new module to Bun),
 * so the process-wide one is only ever read, never filled.
 */
import type { loadAnimationEngine } from '../../../../app/hypermedia/animation-engine.ts';

/** `loadAnimationEngine` is named by a type import because the unused-code check cannot follow the computed path below. */
type Door = typeof import('../../../../app/hypermedia/animation-engine.ts') & {
  readonly loadAnimationEngine: typeof loadAnimationEngine;
};

let copies = 0;

/** A new, never-loaded instance of the door. */
async function freshAnimationEngine(): Promise<Door> {
  copies += 1;
  const path = `../../../../app/hypermedia/animation-engine.ts?fresh=${copies}`;
  return (await import(path)) as Door;
}

/** A new instance of the door, already loaded: `ready()` is true. */
export async function loadedAnimationEngine(): Promise<Door> {
  const door = await freshAnimationEngine();
  await door.loadAnimationEngine();
  return door;
}
