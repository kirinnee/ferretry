/**
 * `durian-markdown/scene`: what lays a state, class or ER diagram out. The package names no such entry, so the builds read the file itself
 * (`../../vite-durian.ts`). Everywhere else (a unit test, the type checker) this stands in for it and finds nothing wrong: there Durian's own parser has asked
 * the engine already, and a diagram it refused never comes this far.
 */
import type { DiagramBlock } from 'durian-markdown';

type Scene = DiagramBlock['anim'];

export const compileScene = (
  _head: Scene['head'],
  _steps: Scene['steps'],
  _base: Scene['base'],
  _info: Scene['info'],
): { readonly errors: readonly unknown[] } => ({ errors: [] });
