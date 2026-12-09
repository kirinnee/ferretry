/**
 * `shell-plugin-ratchet`: the two shells (`packages/cli`, `packages/app`) gain no NEW coupling to a plugin. The shells reach plugins
 * only through generated registries (a file under a `generated/` folder, written by `scripts/gen`); what already reaches one by hand
 * is listed, one line per coupling, in that shell's own allowlist (`shell-plugin-allowlist.d/<shell>.txt`), and the list only SHRINKS.
 *
 * Four kinds of coupling are read (production code only; a shell's own `tests/` follow their code when it moves):
 *   import   an import, re-export or literal dynamic import that lands in `packages/plugins/*`, outside a `generated/` area
 *   state    a literal that spells a subsystem's state folder: `state/<id>/`, `'state', '<id>'` or `internalRootFolder('<id>'`
 *   script   a `package.json` script that names `plugins/` or a `@ferretry/plugin-*` package
 *   dep      a plugin in the shell's `dependencies` / `devDependencies` / `peerDependencies` / `optionalDependencies`
 *
 * COUNTS ARE EXACT BOTH WAYS: a coupling that is not listed is refused (a new one), and a listed line whose coupling is gone is
 * refused too (removing the coupling means deleting its line, so the list never holds a ghost). A line is `<kind> <file> <detail>`
 * with no line number, so an unrelated edit above an import never moves it. Against the base ref (`--base`, CI's `FY_CHECK_BASE`)
 * a line the base does not list is refused as well: you cannot "fix" a new coupling by listing it.
 *
 * The cuts that empty the list are in docs/standards/three-layer-architecture/index.md ("Shells reach plugins only through
 * generated registries"); every refusal here points at that section.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { type Check, type Finding, runMain } from '../gen/lib/check.ts';
import type { ImportEdge } from '../gen/lib/imports.ts';
import type { Workspace, WorkspacePackage } from '../gen/lib/workspace.ts';

export const ALLOWLIST_DIR = 'scripts/validate/shell-plugin-allowlist.d';
const DOC = 'docs/standards/three-layer-architecture/index.md#shells-reach-plugins-only-through-generated-registries';
const NAME = 'shell-plugin-ratchet';

export type CouplingKind = 'import' | 'state' | 'script' | 'dep';
const KINDS: readonly CouplingKind[] = ['import', 'state', 'script', 'dep'];

export interface Coupling {
  readonly shell: string;
  readonly kind: CouplingKind;
  /** Root-relative, `/`-separated. */
  readonly file: string;
  /** What is coupled: the specifier, the subsystem id, the script name or the dependency name. */
  readonly detail: string;
  /** 1-based line in `file`, when the coupling has one. */
  readonly line?: number;
}

export interface Allowed {
  readonly kind: string;
  readonly file: string;
  readonly detail: string;
  /** 1-based line in the allowlist file. */
  readonly line: number;
}

export const keyOf = (c: { kind: string; file: string; detail: string }): string => `${c.kind} ${c.file} ${c.detail}`;
const allowlistPath = (shell: string): string => `${ALLOWLIST_DIR}/${shell}.txt`;
const shellsOf = (ws: Workspace): readonly WorkspacePackage[] => ws.packages.filter(pkg => pkg.kind === 'shell');
const shellName = (pkg: WorkspacePackage): string => basename(pkg.dir);

const NEW_ADVICE = `A shell reaches a plugin only through a generated registry (a generated/ file), so this is not listed and is not added to the list: move the fact into core/the shell, move the verb into the plugin's cli half, or read it from a generated registry. The cuts are in ${DOC}`;

/** Imports from a shell's production code into any plugin that are not in a `generated/` area. One per (file, line, specifier). */
export function importCouplings(edges: readonly ImportEdge[], root: string): Coupling[] {
  const seen = new Set<string>();
  const out: Coupling[] = [];
  for (const edge of edges) {
    if (edge.fromPkg.kind !== 'shell' || edge.toPkg?.kind !== 'plugin') continue;
    if (edge.fromArea === 'generated' || edge.fromArea === 'tests') continue;
    const file = relative(root, edge.from).split('\\').join('/');
    const key = `${file}:${edge.line}:${edge.specifier}`;
    if (seen.has(key)) continue; // `import … ; export … from` on one line is one line
    seen.add(key);
    out.push({ shell: shellName(edge.fromPkg), kind: 'import', file, detail: edge.specifier, line: edge.line });
  }
  return out;
}

const SOURCE_FILE = /\.(?:[cm]?ts|tsx)$/u;
const SKIP_DIR = new Set(['node_modules', 'dist', 'generated', 'tests', '.tmp', 'coverage']);

function* sourcesOf(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIR.has(entry.name)) yield* sourcesOf(join(dir, entry.name));
    } else if (SOURCE_FILE.test(entry.name) && !/\.test\.[cm]?tsx?$/u.test(entry.name)) yield join(dir, entry.name);
  }
}

const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*)/u;

/** A shell source line that spells a subsystem's state folder by path. A comment line is prose, not a read. */
export function stateLiteralIn(line: string, ids: readonly string[]): string | undefined {
  if (ids.length === 0 || COMMENT_LINE.test(line)) return undefined;
  const alt = ids.map(id => id.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('|');
  const match = new RegExp(
    `state/(${alt})/|['"\`]state['"\`]\\s*,\\s*['"\`](${alt})['"\`]|internalRootFolder\\(\\s*['"\`](${alt})['"\`]`,
    'u',
  ).exec(line);
  return match === null ? undefined : (match[1] ?? match[2] ?? match[3]);
}

/** Every state-path literal in a shell's production source. */
export function stateCouplings(ws: Workspace, shell: WorkspacePackage): Coupling[] {
  const ids = ws.subsystems.map(pkg => pkg.id as string);
  const out: Coupling[] = [];
  for (const file of sourcesOf(shell.dir)) {
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((text, at) => {
      const id = stateLiteralIn(text, ids);
      if (id !== undefined)
        out.push({
          shell: shellName(shell),
          kind: 'state',
          file: relative(ws.root, file).split('\\').join('/'),
          detail: id,
          line: at + 1,
        });
    });
  }
  return out;
}

const DEP_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const;

/** Plugins in a shell's `package.json` deps and scripts. */
export function manifestCouplings(ws: Workspace, shell: WorkspacePackage): Coupling[] {
  const path = join(shell.dir, 'package.json');
  if (!existsSync(path)) return [];
  const file = relative(ws.root, path).split('\\').join('/');
  const json = JSON.parse(readFileSync(path, 'utf8')) as Record<string, Record<string, string> | undefined>;
  const text = readFileSync(path, 'utf8').split('\n');
  const lineOf = (needle: string): number | undefined => {
    const at = text.findIndex(row => row.includes(`"${needle}"`));
    return at === -1 ? undefined : at + 1;
  };
  const out: Coupling[] = [];
  for (const field of DEP_FIELDS)
    for (const name of Object.keys(json[field] ?? {}))
      if (ws.byName(name)?.kind === 'plugin' || /^@ferretry\/plugin-/u.test(name))
        out.push({ shell: shellName(shell), kind: 'dep', file, detail: name, ...lineFields(lineOf(name)) });
  for (const [name, command] of Object.entries(json.scripts ?? {}))
    if (/(?:^|[\s/"'])plugins\/|@ferretry\/plugin-/u.test(String(command)))
      out.push({ shell: shellName(shell), kind: 'script', file, detail: name, ...lineFields(lineOf(name)) });
  return out;
}

const lineFields = (line: number | undefined): { line?: number } => (line === undefined ? {} : { line });

/** An allowlist file's lines: blank and `#` lines skipped. A line is `<kind> <file> <detail…>`. */
export function parseAllowlist(text: string): { readonly entries: Allowed[]; readonly bad: number[] } {
  const entries: Allowed[] = [];
  const bad: number[] = [];
  text.split('\n').forEach((raw, at) => {
    const row = raw.trim();
    if (row === '' || row.startsWith('#')) return;
    const parts = row.split(/\s+/u);
    const [kind, file, ...rest] = parts;
    if (kind === undefined || file === undefined || rest.length === 0 || !KINDS.includes(kind as CouplingKind))
      bad.push(at + 1);
    else entries.push({ kind, file, detail: rest.join(' '), line: at + 1 });
  });
  return { entries, bad };
}

function counted<T extends { kind: string; file: string; detail: string }>(items: readonly T[]): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) map.set(keyOf(item), [...(map.get(keyOf(item)) ?? []), item]);
  return map;
}

/** The exact-both-ways comparison of one shell's real couplings with its allowlist. Pure: the planted-violation tests drive it. */
export function ratchetFindings(shell: string, actual: readonly Coupling[], text: string | undefined): Finding[] {
  const list = allowlistPath(shell);
  const findings: Finding[] = [];
  const add = (where: string, message: string): number => findings.push({ check: NAME, where, message });
  if (text === undefined) {
    for (const c of actual)
      add(
        c.line === undefined ? c.file : `${c.file}:${c.line}`,
        `the ${shell} shell couples to a plugin (${c.kind} ${c.detail}) and ${list} does not exist. ${NEW_ADVICE}`,
      );
    return findings;
  }
  const { entries, bad } = parseAllowlist(text);
  for (const at of bad) add(`${list}:${at}`, 'is not "<kind> <file> <detail>" with kind import, state, script or dep');
  const have = counted(actual);
  const listed = counted(entries);
  for (const [key, found] of have) {
    const extra = found.length - (listed.get(key)?.length ?? 0);
    for (const c of found.slice(found.length - Math.max(extra, 0)))
      add(
        c.line === undefined ? c.file : `${c.file}:${c.line}`,
        `the ${shell} shell gains a new plugin coupling (${c.kind} ${c.detail}). ${NEW_ADVICE}`,
      );
  }
  for (const [key, lines] of listed) {
    const extra = lines.length - (have.get(key)?.length ?? 0);
    for (const entry of lines.slice(lines.length - Math.max(extra, 0)))
      add(
        `${list}:${entry.line}`,
        `lists "${key}", which no longer exists: delete this line (the allowlist only shrinks, and a removal deletes its line). Cuts: ${DOC}`,
      );
  }
  return findings;
}

/** A line the allowlist holds that the base does not: the list may only shrink against the base. */
export function growthFindings(shell: string, text: string, baseText: string | undefined, ref: string): Finding[] {
  if (baseText === undefined) return [];
  const list = allowlistPath(shell);
  const baseCount = counted(parseAllowlist(baseText).entries);
  const seen = new Map<string, number>();
  const findings: Finding[] = [];
  for (const entry of parseAllowlist(text).entries) {
    const key = keyOf(entry);
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    if (n > (baseCount.get(key)?.length ?? 0))
      findings.push({
        check: NAME,
        where: `${list}:${entry.line}`,
        message: `lists "${key}", which ${ref} does not: the allowlist only shrinks, so a coupling cannot be fixed by listing it. ${NEW_ADVICE}`,
      });
  }
  return findings;
}

/** A committed file at a git ref, or undefined when the ref or the file is not there (an unreadable base proves nothing). */
export function showAt(root: string, ref: string, path: string): string | undefined {
  const run = spawnSync('git', ['show', `${ref}:${path}`], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return run.status === 0 ? run.stdout : undefined;
}

export const check: Check = {
  name: NAME,
  summary: 'the shells gain no new plugin import, state path, script or dependency; the allowlist only shrinks',
  async run(ctx) {
    const model = await ctx.model();
    const findings: Finding[] = [];
    const imports = importCouplings(model.edges, model.ws.root);
    for (const shell of shellsOf(model.ws)) {
      const name = shellName(shell);
      const actual = [
        ...imports.filter(c => c.shell === name),
        ...stateCouplings(model.ws, shell),
        ...manifestCouplings(model.ws, shell),
      ].sort((a, b) => keyOf(a).localeCompare(keyOf(b)) || (a.line ?? 0) - (b.line ?? 0));
      const path = join(model.ws.root, allowlistPath(name));
      const text = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
      findings.push(...ratchetFindings(name, actual, text));
      if (text !== undefined) {
        const ref = ctx.base ?? 'origin/rebuild/5.0-after';
        findings.push(...growthFindings(name, text, showAt(model.ws.root, ref, allowlistPath(name)), ref));
      }
    }
    return findings;
  },
};

if (import.meta.main) await runMain(check, process.argv.slice(2));
