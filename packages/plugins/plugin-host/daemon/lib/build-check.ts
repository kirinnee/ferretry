import { plainRelativePath } from './files.ts';

/**
 * THE BARRIER. A half of a plugin is built at the owner's yes by a sealed child, and the build's OWN list of the files it read
 * (`bun build --metafile`) decides whether the result may be kept. This is the one rule every plugin-host seam follows: the
 * built files are what is hashed, recorded as approved, run and served, byte for byte, across restarts, and a built file is
 * only ever made from inputs this function accepted. Nothing about how the source SPELLS an import matters: a comment between
 * `from` and the path, a `tsconfig` redirect, an escape, a computed name that a build can see: whatever Bun resolved is here.
 *
 * What it refuses:
 *  - an input outside the approved copy (a relative `../..`, an absolute path, a `node_modules` above it, the editable folder
 *    the copy was made from): the bundle would carry bytes the owner never approved;
 *  - an input Bun LOADED AS CODE (the metafile gives it a `format`) that is not a code file: `daemon/logo.png` imported
 *    `with { type: 'ts' }` runs as code and the review shows "(binary file)". Real assets (an image, a text file) have no
 *    `format`. A code file is checked for UTF-8 and invisible characters before the owner is asked (`sourceProblem`), so what
 *    runs as code is always text the owner could read.
 *
 * Not covered, and declared (docs/code-plugins.md): a built daemon half that computes an import (`import(name)`) or starts a
 * `Worker` at run time can reach any file its owner-rights process can; there is no jail.
 */

/** Files Bun may load as code: source, JSON and TOML. Anything else loaded as code is refused. */
const CODE_INPUT = /\.(?:[cm]?[jt]sx?|json|toml)$/iu;

/** What the metafile says of one input. */
export interface BuildInput {
  readonly format?: string;
}

/** The first reason a build's inputs cannot be kept, or `undefined`. Paths are relative to the copy (the child started there). */
export function buildProblem(inputs: Readonly<Record<string, BuildInput>>): string | undefined {
  for (const [path, input] of Object.entries(inputs)) {
    if (!plainRelativePath(path))
      return `the build read ${path}, a file outside the approved copy; a half may only use files inside its own folder`;
    if (input.format !== undefined && !CODE_INPUT.test(path))
      return `the build loaded ${path} as code, but it is not a code file; only source, JSON and TOML files may run`;
  }
  return undefined;
}
