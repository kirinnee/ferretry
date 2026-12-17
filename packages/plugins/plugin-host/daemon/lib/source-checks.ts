import type { FileSet } from './files.ts';

/** Source files Bun transpiles or bundles. */
const CODE_FILE = /\.[cm]?[jt]sx?$/u;
/** A string that is exactly `macro`: the only thing `with { type: 'macro' }` can be written with. */
const MACRO_ATTRIBUTE = /['"`]macro['"`]/u;
const decoder = new TextDecoder();

/**
 * A Bun macro runs plugin code AT BUILD TIME, in whatever process builds (`import { f } from './m.ts' with { type: 'macro' }`).
 * The client half is built by a sealed Bun run on the approved copy, outside the daemon, so a macro cannot reach it; but a folder that
 * asks for one is refused at the review too, so the owner is never asked to approve code that runs while a bundle is made.
 * It is a refusal of the plain spelling, not a proof: the barrier is where the build runs.
 *
 * Answers the first source file that names a macro, or `undefined`.
 */
export function macroImportIn(files: FileSet): string | undefined {
  return [...files.keys()]
    .sort()
    .find(path => CODE_FILE.test(path) && MACRO_ATTRIBUTE.test(decoder.decode(files.get(path))));
}
