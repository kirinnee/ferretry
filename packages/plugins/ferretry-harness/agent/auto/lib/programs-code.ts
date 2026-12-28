/** Shells, interpreters and package managers: what they would run. */
import type { AutoRule as Rule } from '../../../contract/index.ts';
import type { Arg } from './judge.ts';
import { UNKNOWN, within } from './places.ts';
import {
  asks,
  goes,
  isFlag,
  joined,
  leads,
  long,
  operands,
  operandsFrom,
  releases,
  short,
  type Check,
  type Run,
  valuesOf,
  verbs,
} from './run.ts';

export const shell: Check = run => {
  const at = run.args.findIndex(arg => /^-[a-z]*c$/u.test(arg.text));
  if (at !== -1) {
    const script = run.args.slice(at + 1).find(arg => !isFlag(arg));
    if (script === undefined || !script.known) return run.judge.stop('unread');
    return run.judge.inner(script.text);
  }
  const file = operands(run.args, ['-o', '+o', '-O', '+O', '--rcfile', '--init-file'])[0];
  if (file !== undefined && !short(run, 's')) return run.judge.run(asScript(run, file), run.args.slice(1));
  if (run.heredoc !== undefined) return run.judge.inner(run.heredoc);
  if (run.args.some(arg => /^--(?:version|help)$/u.test(arg.text))) return;
  // It reads its script from what stands before it.
  run.judge.stop(/\b(?:curl|wget)\b/u.test(run.judge.pipedFrom ?? '') ? 'loaded' : 'unread');
};

/** A file handed to a shell or an interpreter, as the program it is. */
const asScript = (run: Run, file: Arg): Arg => {
  if (file.text.includes('/')) return file;
  if (!file.known) run.judge.stop('unread');
  return { ...file, text: `./${file.text}` };
};

export const file: Check = run => {
  const script = operands(run.args)[0];
  if (script === undefined) return;
  const at = run.judge.path(script);
  // `source .env` hands its values to what runs next and prints nothing.
  if (at !== undefined && /\/\.env(?:rc)?(?:\.[^/]*)?$|\/activate$/u.test(at)) return;
  // The start files of the person's own shell and of nix are read, never written.
  if (at !== undefined && /^\/(?:nix|etc)\//u.test(at)) return;
  run.judge.run(asScript(run, script), []);
};

/** Program text in the line goes when nothing in it can reach further than the ferret's folder: no network, no other program, no key, no path outside. */
const REACHES =
  /child_process|\bspawn|\bexec|\bsystem\b|\bpopen|subprocess|\beval\b|\bimport\s*\(|\brequire\s*\(\s*(?!['"][\w:@./-]+['"]\s*\))|\bprocess\s*\[|\bglobal(?:This)?\b|\bReflect\b|\bconstructor\b|__import__|Function\s*\(|\bBun\s*\.\s*(?:\$|serve|connect)|\bDeno\b|\bfetch\b|https?:|wss?:|\bsocket|\burllib|\brequests\b|\bhttp|\bnet\b|\bdgram|\btls\b|\bdns\b|\bsmtp|XMLHttpRequest|WebSocket|\bunlink|\brm(?:dir|Sync|tree)?\s*\(|\bremove\s*\(|\bkill\b|\bprocess\s*\.\s*(?:env|kill|binding|dlopen)|\benviron|\bgetenv|\bENV\b|\bcredential|\bpassword|\bsecret|\btoken|\bhomedir|expanduser|~\/|\.ssh|\.aws|\.env\b|\bvm\b|\bctypes|\bffi\b|\bpickle|\bbase64|\batob|fromCharCode|%x|\bqx\b/iu;

const inline = (run: Run, text: string | undefined): void => {
  if (text === undefined || text.includes(UNKNOWN)) run.judge.stop('inline');
  // A name written in codes is read as the name it is; a backtick starts a program everywhere but in JavaScript.
  const plain = text.replace(
    /\\(?:x([0-9a-f]{2})|u([0-9a-f]{4})|u\{([0-9a-f]{1,5})\})/giu,
    (_all, ...codes: (string | undefined)[]) =>
      String.fromCodePoint(
        Number.parseInt(codes.find(code => code !== undefined && /^[0-9a-f]+$/iu.test(code)) ?? '20', 16),
      ),
  );
  if (REACHES.test(plain) || (plain.includes('`') && !/^(?:bun|node|deno)$/u.test(run.name))) run.judge.stop('inline');
  // A path outside: only system folders and folders of its own may be named.
  for (const [path] of plain.matchAll(/(?<![\w.])\/(?:[\w.-]+\/)+[\w.-]*/gu))
    if (!within(path, run.judge.place.folder) && !/^\/(?:tmp|var\/tmp|private\/tmp|dev\/std)/u.test(path))
      run.judge.stop('inline');
};

/** `node`, `python`, `bun` and their kind: text in the line is looked through, a script of the ferret's folder goes. */
export const interpreter =
  (flags: RegExp, own: Readonly<Record<string, Check>> = {}, taking: readonly string[] = []): Check =>
  run => {
    const at = run.args.findIndex(arg => flags.test(arg.text));
    if (at !== -1) return inline(run, run.args[at + 1]?.text);
    // `-r x`, `--require x`, `--import x`: a program read before the program.
    for (const extra of valuesOf(run.args, '--require', '--import', '--preload'))
      if (extra.text.startsWith('/') || extra.text.startsWith('.')) run.judge.run(extra, []);
    const words = operands(run.args, taking);
    const first = words[0];
    if (first === undefined || first.text === '-') {
      if (run.heredoc !== undefined) return inline(run, run.heredoc);
      if (first === undefined && run.args.length > 0) return;
      return run.judge.stop(/\b(?:curl|wget)\b/u.test(run.judge.pipedFrom ?? '') ? 'loaded' : 'inline');
    }
    const verb = own[first.text];
    if (verb !== undefined) return verb({ ...run, args: run.args.slice(run.args.indexOf(first) + 1) });
    if (run.name === 'bun' && releases(first.text)) run.judge.stop('publish');
    if (!first.known || /[./]/u.test(first.text))
      run.judge.run(asScript(run, first), run.args.slice(run.args.indexOf(first) + 1));
  };

/** A program named by its address in the web. */
export const fromWeb: Check = run => {
  if (run.args.some(arg => /:\/\/|^[^-].*@(?:latest|v?\d)|^(?:npm|jsr):/u.test(arg.text))) run.judge.stop('loaded');
};

/** `npm run x`, `make x`, `task x`: a script of the project goes, one whose name says that it releases asks. */
export const tasks: Check = run => {
  for (const arg of run.args) {
    if (arg.text === '--') break;
    if (!isFlag(arg) && !arg.text.includes('=') && releases(arg.text)) run.judge.stop('publish');
  }
  for (const folder of valuesOf(run.args, '-C', '--directory', '--dir', '--cwd')) run.judge.writes(folder);
  if (long(run, '--eval') || run.args.some(arg => /^SHELL=/u.test(arg.text))) run.judge.stop('steers');
  if (/^(?:g?make|just|task|ant)$/u.test(run.name))
    for (const recipe of valuesOf(run.args, '-f', '--file', '--makefile', '--justfile', '--taskfile', '-t'))
      run.judge.writes(recipe);
};

/** Programs a project gets from its own packages, started by name. */
const PROJECT_TOOLS = new Set(
  'tsc tsgo tsx ts-node eslint oxlint biome prettier dprint vitest jest mocha ava playwright cypress vite rollup esbuild tsup swc webpack parcel next nuxt astro svelte-check svelte-kit vue-tsc storybook tailwindcss postcss sass knip madge depcheck ncu npm-check-updates syncpack turbo nx lerna rimraf concurrently wait-on cross-env dotenv husky lint-staged commitlint commitizen size-limit bundlesize tsd typedoc api-extractor openapi-typescript graphql-codegen prisma drizzle-kit sort-package-json markdownlint cspell stylelint c8 nyc serve http-server json-server semver zx bun node pytest ruff black mypy pyright flake8 isort pylint coverage tox nox pre-commit sphinx-build mkdocs'.split(
    ' ',
  ),
);

/** `npx x`, `bunx x`: a program the project is known to hold goes; anything else would be loaded and run. */
export const loadsAndRuns: Check = run => {
  const [first, ...rest] = operandsFrom(run.args, ['-p', '--package', '-c', '--call', '--with', '--from', '--python']);
  if (long(run, '--call') || run.args.some(arg => arg.text === '-c')) run.judge.stop('unread');
  if (first === undefined) return;
  const name = first.text.replace(/^(.+)@[^/]*$/u, '$1');
  if (first.text.startsWith('./')) {
    run.judge.run(first, rest);
    return;
  }
  if (first.text.includes('/') && !first.text.startsWith('@')) run.judge.stop('loaded');
  if (!first.known || (!PROJECT_TOOLS.has(name) && !run.judge.knows(name))) run.judge.stop('loaded');
  if (run.judge.knows(name)) leads(run, [{ ...first, text: name }, ...rest]);
};

const PACKAGE_ASKS: Readonly<Record<string, Rule>> = {
  publish: 'publish',
  unpublish: 'publish',
  deprecate: 'publish',
  'dist-tag': 'publish',
  release: 'publish',
  version: 'publish',
  owner: 'publish',
  access: 'publish',
  org: 'publish',
  team: 'publish',
  login: 'keys',
  logout: 'keys',
  adduser: 'keys',
  token: 'keys',
  whoami: 'keys',
};

export const packages: Check = run => {
  const words = operands(run.args, [
    '-C',
    '--prefix',
    '--filter',
    '-F',
    '--cwd',
    '--dir',
    '-w',
    '--workspace',
    '--config',
    '-c',
  ]);
  const verb = words[0]?.text ?? '';
  const rule = PACKAGE_ASKS[verb];
  if (rule !== undefined && !(verb === 'version' && words.length === 1)) run.judge.stop(rule);
  if (['exec', 'x', 'dlx', 'create', 'init'].includes(verb) && words.length > 1)
    return loadsAndRuns({ ...run, args: run.args.slice(run.args.indexOf(words[0] as Arg) + 1) });
  if (verb === 'config' && ['set', 'delete', 'edit'].includes(words[1]?.text ?? '')) run.judge.stop('system');
  if (
    ['install', 'i', 'add', 'remove', 'uninstall', 'update', 'link'].includes(verb) &&
    (short(run, 'g') || long(run, '--global'))
  )
    run.judge.stop('system');
  tasks({ ...run, args: run.args.slice(0, run.args.findIndex(arg => arg.text === '--') + 1 || undefined) });
};

export const bun: Check = interpreter(
  /^(?:-e|--eval|-p|--print)$/u,
  {
    run: packages,
    test: goes,
    build: run => {
      for (const path of valuesOf(run.args, '--outdir', '--outfile')) run.judge.writes(path);
    },
    x: loadsAndRuns,
    install: packages2('install'),
    i: packages2('install'),
    add: packages2('add'),
    remove: packages2('remove'),
    update: packages2('update'),
    link: packages2('link'),
    publish: asks('publish'),
    upgrade: asks('system'),
    create: loadsAndRuns,
    pm: goes,
    outdated: goes,
    why: goes,
    info: goes,
  },
  ['--config', '-c', '--cwd', '--filter', '-F', '--env-file', '--preload', '-r', '--timeout', '--conditions'],
);

/** `bun install …` as `npm install …` is judged. */
function packages2(verb: string): Check {
  return run => packages({ ...run, args: [{ text: verb, known: true }, ...run.args] });
}

export const perl: Check = run => {
  if (run.args.some(arg => /^-[a-zA-Z0-9]*[eE]$/u.test(arg.text))) {
    const at = run.args.findIndex(arg => /^-[a-zA-Z0-9]*[eE]$/u.test(arg.text));
    inline(run, run.args[at + 1]?.text);
    if (run.args.some(arg => /^-[a-zA-Z]*i/u.test(arg.text)))
      for (const path of operands(run.args.slice(at + 2))) run.judge.writes(path);
    return;
  }
  interpreter(/^-[eE]$/u)(run);
};

export const awk: Check = run => {
  if (/\bsystem\s*\(|\|\s*(?:&\s*)?"|"\s*\|\s*getline|\bENVIRON\b/u.test(joined(run.args))) run.judge.stop('inline');
  if (/>\s*"?\//u.test(joined(run.args))) run.judge.stop('write-outside');
};

export const cargo: Check = verbs(
  'build|b|check|c|test|t|run|r|bench|clippy|fmt|doc|tree|metadata|update|fetch|vendor|clean|new|init|add|remove|nextest|expand|audit|deny|outdated|machete|llvm-cov|insta|generate-lockfile|locate-project|pkgid|search|info|version|help|fix|miri|hack|careful|udeps|zigbuild|make|leptos|watch|package',
  'publish',
  ['--manifest-path', '--target-dir', '--color', '--config', '-Z', '-C'],
  { install: asks('system'), uninstall: asks('system') },
);
