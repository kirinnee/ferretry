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
 *    as code and the review shows "(binary file)"). Real assets (an image, a text file) have no `format`. This one is exact: it is
 *    Bun's own list of what it read.
 *  - `outputProblem`, on the built DAEMON file: what the build did NOT resolve and so happens when the file runs. A load of a
 *    file by a literal name that survived the build (`import.meta.require('<file>')`, `new Worker('<file>')`,
 *    `import x from '<file>' with { type: 'sqlite' }`) resolves from where the built file sits, which is not inside the
 *    approved copy. A static import the build left behind, and an import attribute, are refused whatever the manifest says: they
 *    are not computed, and no plugin needs them. The rest is a list of SPELLINGS, and it is only BEST EFFORT:
 *      - loading or running code the build did not see (`import(name)`, `eval`, `new Function`, a `Worker`, `vm`,
 *        `WebAssembly`, `Bun.build`, a native library, an alias of any of them) needs `loadsCodeAtRunTime: true`;
 *      - starting a program (`node:child_process`, `Bun.spawn`, `Bun.spawnSync`, `Bun.$`) needs the manifest to name its
 *        `programs`.
 *    The owner is told in red for either.
 *
 * What this is not, and says so (docs/code-plugins.md): a boundary. A closed list of the ways a JavaScript program can load or run
 * code is impossible: reflection reaches the same things under names no list holds (`globalThis[['ev','al'].join('')]`,
 * `Object.getOwnPropertyDescriptor(<any alias of globalThis>, …)`), and a program can start the SAME Bun on any file it can write
 * (`Bun.spawnSync` on the running program's own path, which the programs row catches only because it names `Bun.spawnSync`). The daemon
 * half runs with the owner's rights. A plugin the list does not stop is a gap in the list, not a promise. What the owner is
 * trusting is the plugin's AUTHOR: the check is a net for accidents and a prompt for the review, and a real boundary is
 * the OS limits switch (cgroups and namespaces) or a jail, which are not built.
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
/** Builtin modules that start another program. */
const PROGRAM_STARTING_BUILTINS: ReadonlySet<string> = new Set(['child_process', 'cluster']);

/** A module that is part of Bun (`node:os`, `os`, `bun:sqlite`): not a file of anybody's. */
const builtin = (specifier: string): boolean => specifier.startsWith('bun:') || isBuiltin(specifier);
const bare = (specifier: string): string => specifier.replace(/^node:/u, '');
/** A builtin that runs what it is handed. */
const runsCode = (specifier: string): boolean => CODE_RUNNING_BUILTINS.has(bare(specifier));
/** A builtin that starts programs. */
const startsPrograms = (specifier: string): boolean => PROGRAM_STARTING_BUILTINS.has(bare(specifier));

/** A call that loads a module: the literal argument when it is one (`undefined` for a name only known at run time). */
const LOAD_CALL = /(?:\brequire|__require|\bimport)\s*\(\s*(?:(['"`])([^'"`\\\n]*)\1)?/gu;
/** What Bun writes for a literal `require(…)` in an ES module: the one alias of the loader the build itself makes. */
const BUN_REQUIRE_ALIAS = 'var __require = import.meta.require;';
/** The loader itself, named without a call: an alias the plugin can call later with any name. */
const LOADER_ALIAS = /\bimport\.meta\.require\b(?!\s*\()|\b__require\b(?!\s*\()/u;
/** An import attribute left in the output: Bun has not resolved that import, it loads at run time (`with { type: 'sqlite' }`). */
const IMPORT_ATTRIBUTE = /\b(?:with|assert)\s*\{\s*['"`]?type['"`]?\s*:/u;
/** A name imported from Bun's own module (`import { spawn as s, file } from 'bun'`), and the whole module (`import * as b`, `import b`). */
const BUN_NAMED_IMPORT = /\bimport\s*\{([^}]*)\}\s*from\s*['"]bun['"]/gu;
const BUN_WHOLE_IMPORT = /\bimport\s+(?:\*\s*as\s+)?[\w$]+\s*(?:,[^'"`]*)?from\s*['"]bun['"]/u;

/** The ways a built file can load or run code that was not in the build, each with the words that name it. */
const RUN_TIME_FORMS: readonly (readonly [RegExp, string])[] = [
  [/\b(?:Shared)?Worker\b/u, 'starts a Worker'],
  [/\beval\b/u, 'names eval'],
  [/\bFunction\b/u, 'names the Function constructor'],
  [/\.\s*constructor\b|\bconstructor\s*:|['"`]constructor['"`]/u, 'reaches a constructor by name'],
  [/\bset(?:Timeout|Interval|Immediate)\s*\(\s*['"`]/u, 'hands a string of code to a timer'],
  [/\b(?:globalThis|global|self|window)\s*\[/u, 'reaches a global by a name computed at run time'],
  [/\bReflect\s*\.\s*(?:get|apply|construct)\b/u, 'reaches a function through Reflect'],
  [
    /\bgetOwnProperty(?:Descriptors?|Names)\s*\(\s*(?:globalThis|global|self|window)\b/u,
    'reaches a global through its property descriptor',
  ],
  [/\bprocess\s*\.\s*binding\b/u, 'reaches the process internals'],
  [/\.\s*(?:dlopen|loadExtension)\b|['"`](?:dlopen|loadExtension)['"`]/u, 'loads a native library'],
  [/\bimport\.meta\b(?!\s*\.)/u, 'uses import.meta as a value or by a computed name'],
  [/\bgetBuiltinModule\b/u, 'reaches a builtin module by a name it chooses'],
  [/\bWebAssembly\b/u, 'names WebAssembly'],
  [/\bBun\s*\.\s*(?:build|plugin)\b/u, 'builds or loads code with Bun.build or Bun.plugin'],
];
/** Names Bun's module exports that build or load code. */
const BUN_CODE_NAMES: ReadonlySet<string> = new Set(['build', 'plugin']);
/** Names Bun's module exports that start programs. */
const BUN_PROGRAM_NAMES: ReadonlySet<string> = new Set(['spawn', 'spawnSync', '$']);

/** The ways a built file can start another program (a spelling list, best effort). */
const PROGRAM_FORMS: readonly (readonly [RegExp, string])[] = [
  [/\bBun\s*\.\s*(?:spawn(?:Sync)?\b|\$)/u, 'starts a program with Bun.spawn, Bun.spawnSync or Bun.$'],
  [/\bBun\s*\[/u, 'reaches Bun by a name computed at run time'],
  [/(?<!\btypeof\s+)\bBun\b(?!\s*\.)/u, 'holds Bun as a value, so it can reach spawn, $ and build by name'],
];

const DECLARE =
  'declare `loadsCodeAtRunTime: true` in manifest.ts if the plugin must do this; the owner is then told in red';
const DECLARE_PROGRAMS =
  'name the programs in `programs` in manifest.ts if the plugin must do this; the owner is then told in red';

/** Whether the file imports a name from `bun` that is in `names`. */
function importsBunName(text: string, names: ReadonlySet<string>): boolean {
  for (const found of text.matchAll(BUN_NAMED_IMPORT))
    for (const part of (found[1] ?? '').split(','))
      if (names.has((part.trim().split(/\s+as\s+/u)[0] ?? '').trim())) return true;
  return false;
}

/**
 * The first reason a BUILT DAEMON FILE cannot be kept, or `undefined`. `imports` are the specifiers the built text still
 * imports (Bun's own scan of it); a builtin is fine, anything else is a load the build did not resolve. Linear in the text.
 * BEST EFFORT: a list of spellings, not a boundary (see the head of this file). `startsProgramsDeclared` is the manifest
 * naming `programs`.
 */
export function outputProblem(
  text: string,
  imports: readonly string[],
  loadsCodeAtRunTime: boolean,
  startsProgramsDeclared = false,
): string | undefined {
  for (const specifier of imports)
    if (!builtin(specifier))
      return `the built file still imports ${JSON.stringify(specifier)}, which the build did not resolve, so it would load from outside the approved copy when it runs`;
  if (IMPORT_ATTRIBUTE.test(text))
    return 'the built file imports a file with an import attribute (`with { type: … }`) that the build did not resolve, so it would load from outside the approved copy when it runs';
  if (!startsProgramsDeclared) {
    const problem = programProblem(text, imports);
    if (problem !== undefined) return problem;
  }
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
  if (importsBunName(text, BUN_CODE_NAMES))
    return `the built file imports build or plugin from bun, so it can build and run code that was not in the build; ${DECLARE}`;
  for (const [form, what] of RUN_TIME_FORMS)
    if (form.test(text)) return `the built file ${what}, so it can run code that was not in the build; ${DECLARE}`;
  return undefined;
}

/** The first way a built file starts another program, or `undefined`. A program it starts is outside everything this file reads. */
function programProblem(text: string, imports: readonly string[]): string | undefined {
  const starts = (what: string): string => `the built file starts a program (${what}); ${DECLARE_PROGRAMS}`;
  for (const specifier of imports)
    if (startsPrograms(specifier)) return starts(`it imports ${JSON.stringify(specifier)}`);
  for (const call of text.matchAll(LOAD_CALL)) {
    const literal = call[2];
    if (literal !== undefined && startsPrograms(literal)) return starts(`it loads ${JSON.stringify(literal)}`);
  }
  if (importsBunName(text, BUN_PROGRAM_NAMES)) return starts('it imports spawn, spawnSync or $ from bun');
  if (BUN_WHOLE_IMPORT.test(text)) return starts('it imports the whole bun module, which holds spawn and $');
  for (const [form, what] of PROGRAM_FORMS) if (form.test(text)) return starts(what);
  return undefined;
}
