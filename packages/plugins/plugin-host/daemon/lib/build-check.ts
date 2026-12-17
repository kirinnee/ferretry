import { isBuiltin } from 'node:module';
import { CODE_INPUT, plainRelativePath } from './files.ts';

/**
 * THE BARRIER. A half of a plugin is built at the owner's yes by a sealed child, and what that build produced decides whether
 * the result may be kept. This is the one rule every plugin-host seam follows: the built files are what is hashed, recorded as
 * approved, run and served, byte for byte, across restarts, and a built file is only ever made from inputs this file accepted.
 * Nothing about how the source SPELLS an import matters: a comment between `from` and the path, a `tsconfig` redirect, an
 * escape, a computed name that a build can see: whatever Bun resolved is here, and what it left for run time is read off the
 * OUTPUT, which Bun has already normalised (comments, escapes and `['require']` are gone by then).
 *
 * Two checks, one on each side of the build:
 *
 *  - `buildProblem`, on the build's own list of INPUTS (`bun build --metafile`): an input outside the approved copy (a relative
 *    `../..`, an absolute path, a `node_modules` above it, the editable folder the copy was made from), or an input Bun LOADED
 *    AS CODE (the metafile gives it a `format`) that is not a code file (`daemon/logo.png` imported `with { type: 'ts' }` runs
 *    as code and the review shows "(binary file)"). Real assets (an image, a text file) have no `format`.
 *  - `outputProblem`, on the built DAEMON file: what the build did NOT resolve and so happens when the file runs. A load of a
 *    file by a literal name that survived the build (`import.meta.require('<file>')`, `new Worker('<file>')`,
 *    `import x from '<file>' with { type: 'sqlite' }`) resolves from where the built file sits, which is not inside the
 *    approved copy, and a load of a name only known at run time (`import(name)`, `eval(code)`, `new Function(code)`, a
 *    `Worker`) reaches anything. A plugin that needs one says so in its manifest (`loadsCodeAtRunTime: true`); the owner is
 *    then told in red, and the build keeps them. Anything else is refused. A static import the build left behind, and an
 *    import attribute, are refused whatever the manifest says: they are not computed, and no plugin needs them.
 *
 * What this is not, and says so (docs/code-plugins.md): a lexical reading of the output. It refuses every spelling Bun can
 * produce for the loads above, aliases included, but a program that builds the NAME of a thing at run time
 * (`globalThis['ev' + 'al']`) is not a jail's problem solved: the daemon half runs with the owner's rights, and nothing here
 * stops a program that is already running from reaching any file the owner can. The declaration and the red flag are the
 * answer for a plugin that does it on purpose.
 */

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

/** Builtin modules that run code the plugin hands them (a string to a VM, a file to a thread, a `require` made by hand, a native library). */
const CODE_RUNNING_BUILTINS: ReadonlySet<string> = new Set([
  'vm',
  'worker_threads',
  'module',
  'bun:ffi',
  'bun:jsc',
  'inspector',
  'repl',
]);

/** A module that is part of Bun (`node:os`, `os`, `bun:sqlite`): not a file of anybody's. */
const builtin = (specifier: string): boolean => specifier.startsWith('bun:') || isBuiltin(specifier);
/** A builtin that runs what it is handed. */
const runsCode = (specifier: string): boolean => CODE_RUNNING_BUILTINS.has(specifier.replace(/^node:/u, ''));

/** A call that loads a module: the literal argument when it is one (`undefined` for a name only known at run time). */
const LOAD_CALL = /(?:\brequire|__require|\bimport)\s*\(\s*(?:(['"`])([^'"`\\\n]*)\1)?/gu;
/** What Bun writes for a literal `require(…)` in an ES module: the one alias of the loader the build itself makes. */
const BUN_REQUIRE_ALIAS = 'var __require = import.meta.require;';
/** The loader itself, named without a call: an alias the plugin can call later with any name. */
const LOADER_ALIAS = /import\.meta\.require\b(?!\s*\()/u;
/** An import attribute left in the output: Bun has not resolved that import, it loads at run time (`with { type: 'sqlite' }`). */
const IMPORT_ATTRIBUTE = /\b(?:with|assert)\s*\{\s*['"`]?type['"`]?\s*:/u;

/** The ways a built file can load or run code that was not in the build, each with the words that name it. */
const RUN_TIME_FORMS: readonly (readonly [RegExp, string])[] = [
  [/\b(?:Shared)?Worker\b/u, 'starts a Worker'],
  [/\beval\b/u, 'names eval'],
  [/\bFunction\b/u, 'names the Function constructor'],
  [/\.\s*constructor\s*\(|\[\s*['"`]constructor['"`]\s*\]/u, 'calls a constructor it reaches by name'],
  [/\bset(?:Timeout|Interval|Immediate)\s*\(\s*['"`]/u, 'hands a string of code to a timer'],
  [/\b(?:globalThis|global|self|window)\s*\[/u, 'reaches a global by a name computed at run time'],
  [/\bReflect\s*\.\s*(?:get|apply|construct)\b/u, 'reaches a function through Reflect'],
  [/\bprocess\s*\.\s*(?:dlopen|binding)\b/u, 'loads a native library'],
];

const DECLARE =
  'declare `loadsCodeAtRunTime: true` in manifest.ts if the plugin must do this; the owner is then told in red';

/**
 * The first reason a BUILT DAEMON FILE cannot be kept, or `undefined`. `imports` are the specifiers the built text still
 * imports (Bun's own scan of it); a builtin is fine, anything else is a load the build did not resolve. Linear in the text.
 */
export function outputProblem(
  text: string,
  imports: readonly string[],
  loadsCodeAtRunTime: boolean,
): string | undefined {
  for (const specifier of imports)
    if (!builtin(specifier))
      return `the built file still imports ${JSON.stringify(specifier)}, which the build did not resolve, so it would load from outside the approved copy when it runs`;
  if (IMPORT_ATTRIBUTE.test(text))
    return 'the built file imports a file with an import attribute (`with { type: … }`) that the build did not resolve, so it would load from outside the approved copy when it runs';
  if (loadsCodeAtRunTime) return undefined;
  for (const specifier of imports)
    if (runsCode(specifier))
      return `the built file imports ${JSON.stringify(specifier)}, which runs code it is handed; ${DECLARE}`;
  const loader = text.replace(BUN_REQUIRE_ALIAS, '');
  if (LOADER_ALIAS.test(loader))
    return `the built file keeps the module loader in a name it can call later with any file; ${DECLARE}`;
  for (const call of text.matchAll(LOAD_CALL)) {
    const literal = call[2];
    if (literal === undefined)
      return `the built file loads a module by a name only known when it runs (import, require); ${DECLARE}`;
    if (!builtin(literal) || runsCode(literal))
      return `the built file loads ${JSON.stringify(literal)} when it runs, which is not part of what you approve; ${DECLARE}`;
  }
  for (const [form, what] of RUN_TIME_FORMS)
    if (form.test(text)) return `the built file ${what}, so it can run code that was not in the build; ${DECLARE}`;
  return undefined;
}
