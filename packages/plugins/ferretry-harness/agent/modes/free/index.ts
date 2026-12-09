import type { ModeDeps, ModeDriver } from '../../../contract/index.ts';

/** The Freehand port: one bash tool, the model manages its own context. Built by the free-mode PR (C). */
export function freeMode(_deps: ModeDeps): ModeDriver {
  throw new Error('not built yet');
}
