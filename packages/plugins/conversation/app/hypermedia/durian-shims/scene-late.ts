/**
 * DURIAN'S SCENE COMPILER BOUNDARY. Animation fences are held as code before parsing, so the parser never compiles them.
 * The build adapter redirects the parser's scene imports here to keep the compiler out of the worker and first load.
 * An accidental compiler call fails closed while no scene module is bound. Bun tests use Durian's own compiler.
 */

interface Scene {
  readonly compileScene: (...args: readonly unknown[]) => unknown;
  readonly sceneLlm: (...args: readonly unknown[]) => unknown;
  readonly KINDS: readonly string[];
}

let bound: Scene | undefined;

/** What the animation's chunk registers when it evaluates. */
export function bindScene(scene: Scene): void {
  bound = scene;
  KINDS = scene.KINDS;
}

const scene = (): Scene => {
  if (bound === undefined) throw new Error('an animation was read before its engine arrived');
  return bound;
};

export const compileScene = (...args: readonly unknown[]): unknown => scene().compileScene(...args);
export const sceneLlm = (...args: readonly unknown[]): unknown => scene().sceneLlm(...args);
/** A live binding: empty until the engine is here. Durian re-exports it for its checker, which a message never runs. */
export let KINDS: readonly string[] = [];
