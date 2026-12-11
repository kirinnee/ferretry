/**
 * `upgrade-fixture` (CORE-76; `docs/upgrade-step.md`): the honesty check for the one forward upgrade step of a stored file.
 * A step nobody ran against real bytes is a guess, and a `format` bump with no step silently makes the owner's data
 * unreadable, so four rules, all read from the source (nothing is imported or run):
 *
 * 1. A `defineState` with an upgrade step (`run` or `add`) has a FIXTURE `tests/fixtures/upgrade/<name>.v<N-1>.<ext>` in
 *    its own package: real bytes written by the release that had format N-1 (a JSON/JSONL fixture says `"format": N-1`
 *    first), and a test in that package that names the fixture file, so the step was opened through the real opener.
 * 2. A `format` bump against the base branch on a def with NO `upgrade` fails, unless its store is `sqlite-cache` (a cache
 *    is rebuilt), `secret` or `opaque` (bytes have no format), or the def is `upgrade: { none: '<reason>' }` (the owner's
 *    data is then dropped on purpose, and a review sees it). Skipped, and said nowhere, when the base cannot be read.
 * 3. A step lives in its own `<name>.upgrade.ts` and `run` is imported from there; that file may import only
 *    `@ferretry/std` and `zod` and may name no clock, no IO and no randomness, so `run` stays pure.
 * 4. The old `one-format` check stays: the READER still accepts exactly one format.
 * 5. A sqlite `add` step (CORE-76b) is only safe while the plugin's schema list stays where it was: a test in the package
 *    must call `pinPluginSchema`, which fails with "append new CREATEs to the end of add".
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { parseSync } from 'oxc-parser';
import { type AstNode, type Check, type Finding, memberPath, nameOf, runMain, walk } from '../gen/lib/check.ts';
import { loadWorkspace, sourceFiles } from '../gen/lib/workspace.ts';

const CHECK = 'upgrade-fixture';
const EXEMPT_STORES = new Set(['sqlite-cache', 'secret', 'opaque']);
const EXTENSION: Readonly<Record<string, string>> = { json: 'json', jsonl: 'jsonl', sqlite: 'sqlite' };
/** The modules a step file may import: nothing that reaches the disk, the network or a clock. */
const ALLOWED_IMPORT = /^(?:zod|@ferretry\/std(?:\/[A-Za-z0-9_./-]+)?)$/u;
/** Names that make a step impure: a clock, IO, randomness, the process. */
const IMPURE = new Set([
  'Date',
  'performance',
  'process',
  'Bun',
  'fetch',
  'crypto',
  'setTimeout',
  'setInterval',
  'require',
]);

interface Parsed {
  readonly program: AstNode;
  line(offset: number): number;
}

function parseSource(filename: string, source: string): Parsed {
  const program = parseSync(filename, source, { sourceType: 'module' }).program as unknown as AstNode;
  const starts: number[] = [0];
  for (let i = 0; i < source.length; i++) if (source.charCodeAt(i) === 10) starts.push(i + 1);
  return {
    program,
    line: offset => {
      let lo = 0;
      let hi = starts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if ((starts[mid] as number) <= offset) lo = mid;
        else hi = mid - 1;
      }
      return lo + 1;
    },
  };
}

/** One `defineState({ … })` as the source writes it. */
export interface StateDefFact {
  readonly line: number;
  readonly name: string;
  readonly path?: string;
  readonly store?: string;
  readonly format?: number;
  /** `step`: `run` or `add`; `none`: a reasoned no; `absent`. */
  readonly upgrade: 'step' | 'none' | 'absent';
  /** Where `run` came from: the module an imported identifier names, or `inline` for a function written in place. */
  readonly runFrom?: string;
  /** `true` when the step is a sqlite `add` step. */
  readonly add?: true;
}

const literal = (node: AstNode | null | undefined): string | number | undefined =>
  node != null && node.type === 'Literal' && (typeof node.value === 'string' || typeof node.value === 'number')
    ? node.value
    : undefined;

const propsOf = (object: AstNode): ReadonlyMap<string, AstNode> => {
  const props = new Map<string, AstNode>();
  for (const prop of object.properties as readonly AstNode[])
    if (prop.type === 'Property') {
      const key = nameOf(prop.key) ?? literal(prop.key as AstNode);
      if (typeof key === 'string') props.set(key, prop.value as AstNode);
    }
  return props;
};

/** Every `defineState({ … })` in one source text. A def the source builds from variables or spreads is not listed. */
export function defsOf(filename: string, source: string): StateDefFact[] {
  if (!source.includes('defineState(')) return [];
  const parsed = parseSource(filename, source);
  const imports = new Map<string, string>();
  walk(parsed.program, node => {
    if (node.type !== 'ImportDeclaration') return;
    const from = literal(node.source as AstNode);
    if (typeof from !== 'string') return;
    for (const specifier of (node.specifiers as readonly AstNode[]) ?? []) {
      const local = nameOf(specifier.local);
      if (local !== undefined) imports.set(local, from);
    }
  });
  // `const NAME = 'x'` / `const FORMAT = 3` in this file: a def that names its name or format by a constant is read too.
  const constants = new Map<string, string | number>();
  walk(parsed.program, node => {
    if (node.type !== 'VariableDeclarator') return;
    const id = nameOf(node.id as AstNode);
    const value = literal(node.init as AstNode | null);
    if (id !== undefined && value !== undefined) constants.set(id, value);
  });
  const valueOf = (node: AstNode | undefined): string | number | undefined =>
    node !== undefined && node.type === 'Identifier' ? constants.get(node.name as string) : literal(node);
  const found: StateDefFact[] = [];
  walk(parsed.program, node => {
    if (node.type !== 'CallExpression') return;
    const callee = node.callee as AstNode;
    if (callee.type !== 'Identifier' || callee.name !== 'defineState') return;
    const [first] = node.arguments as readonly AstNode[];
    if (first === undefined || first.type !== 'ObjectExpression') return;
    const props = propsOf(first);
    const name = valueOf(props.get('name'));
    if (typeof name !== 'string') return;
    const path = valueOf(props.get('path'));
    const store = valueOf(props.get('store'));
    const format = valueOf(props.get('format'));
    const upgrade = props.get('upgrade');
    let kind: StateDefFact['upgrade'] = 'absent';
    let runFrom: string | undefined;
    let add = false;
    if (upgrade !== undefined && upgrade.type === 'ObjectExpression') {
      const inner = propsOf(upgrade);
      if (inner.has('none')) kind = 'none';
      else if (inner.has('run') || inner.has('add')) kind = 'step';
      add = inner.has('add');
      const run = inner.get('run');
      // `{ from: 1, run }`: the shorthand property's value is the identifier itself. An identifier that is NOT imported
      // (a local function or constant) is written in place, like an inline function: it cannot be proved pure from here.
      if (run !== undefined)
        runFrom = run.type === 'Identifier' ? (imports.get(run.name as string) ?? 'inline') : 'inline';
    } else if (upgrade !== undefined) kind = 'step';
    found.push({
      line: parsed.line(node.start),
      name,
      ...(typeof path === 'string' ? { path } : {}),
      ...(typeof store === 'string' ? { store } : {}),
      ...(typeof format === 'number' ? { format } : {}),
      upgrade: kind,
      ...(runFrom === undefined ? {} : { runFrom }),
      ...(add ? { add: true as const } : {}),
    });
  });
  return found;
}

/** What is wrong with a step file: an import outside the allowed pair, or a name that reaches a clock or IO. */
export function impureIn(filename: string, source: string, where: string): Finding[] {
  const parsed = parseSource(filename, source);
  const findings: Finding[] = [];
  const say = (node: AstNode, message: string): void => {
    findings.push({ check: CHECK, where: `${where}:${parsed.line(node.start)}`, message });
  };
  walk(parsed.program, (node, parents) => {
    const parent = parents[parents.length - 1];
    // `old.process` and `{ Date: 1 }` name a field, not the global.
    const isField =
      parent !== undefined &&
      ((parent.type === 'MemberExpression' && parent.property === node && parent.computed !== true) ||
        (parent.type === 'Property' && parent.key === node && parent.computed !== true && parent.shorthand !== true) ||
        (parent.type === 'TSPropertySignature' && parent.key === node));
    if (
      node.type === 'ImportDeclaration' ||
      node.type === 'ExportNamedDeclaration' ||
      node.type === 'ExportAllDeclaration'
    ) {
      const from = literal(node.source as AstNode | undefined);
      if (typeof from === 'string' && !ALLOWED_IMPORT.test(from))
        say(node, `an upgrade step imports "${from}"; it may import only @ferretry/std and zod, so it stays pure`);
    } else if (node.type === 'ImportExpression') say(node, 'an upgrade step may not import dynamically');
    else if (node.type === 'Identifier' && !isField && IMPURE.has(node.name as string))
      say(node, `an upgrade step names ${node.name as string}: a step has no clock, no IO and no process`);
    else if (node.type === 'MemberExpression') {
      const path = memberPath(node)?.join('.');
      if (path === 'Math.random') say(node, 'an upgrade step names Math.random: a step is deterministic');
    }
  });
  return findings;
}

/** What the check reads, so a test hands it a planted tree and a base. */
export interface UpgradeWorld {
  readonly root: string;
  /** Source files of every core and plugin package, absolute, with the package folder (relative to `root`) each is in. */
  readonly sources: readonly { readonly file: string; readonly pkg: string }[];
  readonly read: (absolute: string) => string | undefined;
  /** Files under a folder, absolute, recursively; none when it does not exist. */
  readonly list: (absolute: string) => readonly string[];
  /** The file at `relative` on the base branch, or `undefined` when it did not exist there. */
  readonly base?: (relative: string) => string | undefined;
  /** Files that differ from the base (relative); absent when the base cannot be read. */
  readonly changed?: readonly string[];
}

const posix = (path: string): string => (sep === '/' ? path : path.split(sep).join('/'));

export function upgradeFindings(world: UpgradeWorld): Finding[] {
  const findings: Finding[] = [];
  const say = (where: string, message: string): void => void findings.push({ check: CHECK, where, message });
  const rel = (file: string): string => posix(relative(world.root, file));
  for (const { file, pkg } of world.sources) {
    const where = rel(file);
    const source = world.read(file);
    if (source === undefined) continue;
    if (file.endsWith('.upgrade.ts')) findings.push(...impureIn(file, source, where));
    for (const def of defsOf(file, source)) {
      const here = `${where}:${def.line}`;
      if (def.upgrade === 'step') {
        if (def.runFrom === 'inline' || (def.runFrom !== undefined && !def.runFrom.endsWith('.upgrade.ts')))
          say(here, `${def.name}: the step's run must be imported from its own <name>.upgrade.ts file`);
        if (def.format === undefined || def.store === undefined) continue;
        if (
          def.add === true &&
          !world
            .list(join(world.root, pkg, 'tests'))
            .some(path => /\.test\.tsx?$/u.test(path) && (world.read(path) ?? '').includes('pinPluginSchema('))
        )
          say(
            here,
            `${def.name} has a sqlite \`add\` step but no test in ${pkg} calls pinPluginSchema(\u2026) with its plugin schema list: append new CREATEs to the end of add, never to the plugin list`,
          );
        const extension = EXTENSION[def.store];
        if (extension === undefined) continue;
        const fixtureName = `${def.name}.v${def.format - 1}.${extension}`;
        const fixture = join(world.root, pkg, 'tests', 'fixtures', 'upgrade', fixtureName);
        const bytes = world.read(fixture);
        if (bytes === undefined || bytes.length === 0) {
          say(
            here,
            `${def.name} has an upgrade step but no fixture ${posix(join(pkg, 'tests/fixtures/upgrade', fixtureName))} (real bytes written by format ${def.format - 1})`,
          );
          continue;
        }
        if (extension !== 'sqlite') {
          let first: unknown;
          try {
            first = JSON.parse(
              extension === 'jsonl' ? (bytes.split('\n').find(line => line.trim() !== '') ?? '') : bytes,
            );
          } catch {
            first = undefined;
          }
          if ((first as { format?: unknown } | undefined)?.format !== def.format - 1)
            say(
              here,
              `fixture ${fixtureName} does not start at "format": ${def.format - 1}, so it is not what format ${def.format - 1} wrote`,
            );
        }
        const tests = world.list(join(world.root, pkg, 'tests')).filter(path => /\.test\.tsx?$/u.test(path));
        if (!tests.some(path => (world.read(path) ?? '').includes(fixtureName)))
          say(
            here,
            `no test in ${pkg} names the fixture ${fixtureName}: open it through the real opener and assert format ${def.format}`,
          );
      }
    }
    // A format bump against the base with no upgrade (rule 2).
    if (world.base !== undefined && world.changed?.includes(where) === true) {
      const before = world.base(where);
      if (before === undefined) continue;
      const earlier = defsOf(file, before);
      for (const def of defsOf(file, source)) {
        if (def.format === undefined || def.upgrade !== 'absent') continue;
        if (def.store !== undefined && EXEMPT_STORES.has(def.store)) continue;
        const was = earlier.find(other => other.name === def.name && other.path === def.path);
        if (was?.format !== undefined && def.format > was.format)
          say(
            `${where}:${def.line}`,
            `${def.name}: format ${was.format} → ${def.format} with no upgrade: add \`upgrade: { from: ${def.format - 1}, run }\` (or \`upgrade: { none: '<why the data is dropped>' }\`)`,
          );
      }
    }
  }
  return findings;
}

const git = (root: string, args: readonly string[]): string | undefined => {
  try {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return undefined;
  }
};

/** The merge-base with the base ref and what differs from it, or `undefined` when the checkout cannot say. */
function baseOf(root: string, ref: string): Pick<UpgradeWorld, 'base' | 'changed'> {
  const mergeBase = git(root, ['merge-base', 'HEAD', ref])?.trim();
  if (mergeBase === undefined || mergeBase === '') return {};
  const changed = git(root, ['diff', '--name-only', mergeBase]);
  if (changed === undefined) return {};
  return {
    changed: changed.split('\n').filter(line => line !== ''),
    base: relativePath => git(root, ['show', `${mergeBase}:${relativePath}`]),
  };
}

function listFiles(folder: string): string[] {
  if (!existsSync(folder)) return [];
  const found: string[] = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const path = join(folder, entry.name);
    if (entry.isDirectory()) found.push(...listFiles(path));
    else found.push(path);
  }
  return found;
}

export const check: Check = {
  name: CHECK,
  summary: 'every stored file with an upgrade step has a real old fixture and a pure step; a format bump has a step',
  async run(ctx) {
    const ws = loadWorkspace(ctx.root);
    const sources = ws.packages
      .filter(pkg => pkg.kind === 'core' || pkg.kind === 'plugin')
      .filter(pkg => ctx.packageId === undefined || pkg.id === ctx.packageId)
      .flatMap(pkg => sourceFiles(pkg, { tests: false }).map(file => ({ file, pkg: pkg.rel })));
    return upgradeFindings({
      root: ws.root,
      sources,
      read: absolute => (existsSync(absolute) ? readFileSync(absolute, 'utf8') : undefined),
      list: listFiles,
      ...baseOf(ctx.root, ctx.base ?? 'origin/rebuild/5.0-after'),
    });
  },
};

if (import.meta.main) await runMain(check, process.argv.slice(2));
