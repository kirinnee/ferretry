/**
 * The never-block counters: every place daemon code can read more than a page, by PARSING it (CORE-8).
 *
 * WHY. The daemon's one main thread answers every client, and a list that walks a whole store, a read that takes a whole
 * file, a json document with no size cap or a sqlite query with no LIMIT costs more with every day of history. Each is
 * cheap on a test home and an outage on the owner's (10k ferrets, 8,400 tasks, 66k transcripts). `no-sync-io` already
 * counts the calls that block the thread; this counts the ones that GROW. A new one must be declared with its reason,
 * so adding it is a decision a reviewer sees, never an accident.
 *
 * WHAT COUNTS (four rules, each a count per file in the ledger):
 *   walk        `readdir`, `readdirSync`, `opendir`, `opendirSync`, `glob`, `globSync`, `new Glob(…)`, `<state>.list(…)`
 *               and `<state>.entries(…)`:
 *               a whole folder, a whole collection (`list`) or a store's own directory listing (`entries`).
 *   whole-read  `readFile`, `readFileSync`, `<state>.records(…)`, `<state>.lines(…)` (a whole journal streamed) and
 *               `Bun.file(…).text()/.json()/.bytes()/.arrayBuffer()`, also through a name bound to `Bun.file(…)`:
 *               a file taken whole, whatever its size.
 *   sqlite      a `SELECT`/`WITH` written out as a string in `.query(…)` or `.prepare(…)` with no `LIMIT`. A lone-aggregate
 *               `SELECT count(*)` and a query that is straight away `.get()` (one row) are one row by shape and not counted.
 *               SQL that is not written out where it is passed (a variable, a built string) cannot be judged and is not counted.
 *   json-state  a `defineState({ store: 'json', … })` with no `maxBytes`: a document nothing stops from growing.
 *
 * The first three read daemon halves and the kernel host (the code that serves requests); `json-state` reads every
 * non-test package file, because a state def lives in a contract, not in a daemon.
 *
 * WHAT IS REFUSED OUTRIGHT. Binding a counted function to ANOTHER NAME (`import { readdir as ls }`,
 * `const { readdir: ls } = fs`, `const ls = readdir`, `const read = fs.readFile`): every later call of the new
 * name would be invisible to the count.
 *
 * NOT YET: the "non-GET route without an idempotency mark" rule waits for the route mark (CORE-0 / CORE-6b); a rule
 * for a field that does not exist would count nothing and say it checked.
 *
 * THE LEDGER (`scripts/validate/unbounded-allowlist.txt`): `<count> <path>::<rule>  # <why>`, EXACT BOTH WAYS, like the
 * sync-IO ledger: more fails (a new unbounded read) and fewer fails too (lower the line), so the file is the true inventory.
 *
 * Usage: `bun scripts/validate/no-unbounded.ts <repo root> [--print]` (`--print` writes today's counts as ledger lines);
 * exits 0 clean, 1 a violation, 2 a broken gate.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseSync } from 'oxc-parser';
import { parseLedger } from './no-sync-io.ts';

export const LEDGER = 'scripts/validate/unbounded-allowlist.txt';

export type Rule = 'walk' | 'whole-read' | 'sqlite' | 'json-state';

/** Test and test-support files hold no product read: they are filtered after the listing (a git exclude pathspec lists nothing here). */
const isProduct = (path: string): boolean => !/(^|\/)(tests|testing)\/|\.test\.tsx?$/u.test(path);
/** The code that serves requests: every daemon half and the kernel's host. */
const DAEMON_SCOPES = [
  ':(glob)packages/core/kernel/host/**/*.ts',
  ':(glob)packages/core/*/daemon/**/*.ts',
  ':(glob)packages/plugins/*/daemon/**/*.ts',
];
/** Every product file: a state def lives in a contract. */
const DEF_SCOPES = [':(glob)packages/**/*.ts'];

const WALK_NAMES: ReadonlySet<string> = new Set([
  'readdir',
  'readdirSync',
  'opendir',
  'opendirSync',
  'glob',
  'globSync',
]);
const READ_NAMES: ReadonlySet<string> = new Set(['readFile', 'readFileSync']);
const COUNTED_NAMES: ReadonlySet<string> = new Set([...WALK_NAMES, ...READ_NAMES]);
const FILE_BODY_METHODS: ReadonlySet<string> = new Set(['text', 'json', 'bytes', 'arrayBuffer']);
const SQL_METHODS: ReadonlySet<string> = new Set(['query', 'prepare']);

export interface Hit {
  readonly rule: Rule;
  readonly line: number;
  readonly text: string;
}

export interface FileScan {
  readonly hits: readonly Hit[];
  readonly aliases: readonly { readonly line: number; readonly text: string }[];
  /** Set when the file would not parse: it is refused, never counted as clean. */
  readonly unparsable?: string;
}

interface Node {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly [field: string]: unknown;
}

const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string';

/** Subtrees that only describe types: nothing in them runs. */
const TYPE_ONLY: ReadonlySet<string> = new Set([
  'TSTypeAnnotation',
  'TSInterfaceDeclaration',
  'TSTypeAliasDeclaration',
  'TSTypeQuery',
  'TSTypeReference',
  'TSTypeParameterDeclaration',
  'TSTypeParameterInstantiation',
  'TSDeclareFunction',
  'TSIndexSignature',
  'TSMethodSignature',
  'TSPropertySignature',
]);

/** A name or string a node spells statically: an identifier, a string literal, a template with no holes. */
function staticName(node: unknown): string | undefined {
  if (!isNode(node)) return undefined;
  if (node.type === 'Identifier' && typeof node.name === 'string') return node.name;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral' && Array.isArray(node.expressions) && node.expressions.length === 0) {
    const quasi = (node.quasis as Node[] | undefined)?.[0]?.value as { cooked?: unknown } | undefined;
    return typeof quasi?.cooked === 'string' ? quasi.cooked : undefined;
  }
  return undefined;
}

/** All the text of a template (its holes read as a space) or a string literal: enough to read a statement's shape. */
function sqlText(node: unknown): string | undefined {
  if (!isNode(node)) return undefined;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral') {
    const quasis = (node.quasis as Node[] | undefined) ?? [];
    return quasis.map(quasi => String((quasi.value as { cooked?: unknown } | undefined)?.cooked ?? '')).join(' ');
  }
  return undefined;
}

/** Whether a statement is a read that can return many rows: a SELECT/WITH with no LIMIT that is not one aggregate row. */
export function isUnlimitedSelect(sql: string): boolean {
  const text = sql
    .replace(/--[^\n]*/gu, ' ')
    .replace(/\/\*[\s\S]*?\*\//gu, ' ')
    .trim();
  if (!/^(select|with)\b/iu.test(text)) return false;
  if (/\blimit\b/iu.test(text)) return false;
  if (/^select\s+(count|max|min|sum|avg|total)\s*\(/iu.test(text) && !/\bgroup\s+by\b/iu.test(text)) return false;
  return true;
}

/** The last name of a member chain: `a.b.state` → `state`; `state` → `state`. */
function lastName(node: unknown): string | undefined {
  if (!isNode(node)) return undefined;
  if (node.type === 'Identifier') return staticName(node);
  if (node.type === 'MemberExpression' && node.computed !== true) return staticName(node.property);
  return undefined;
}

/** Whether a node is `Bun.file(…)`. */
function isBunFileCall(node: Node): boolean {
  const callee = node.callee as Node | undefined;
  return (
    node.type === 'CallExpression' &&
    callee?.type === 'MemberExpression' &&
    lastName(callee.object) === 'Bun' &&
    staticName(callee.property) === 'file'
  );
}

/** Names bound to `Bun.file(…)` anywhere in the file: `const file = Bun.file(p)` — the exists-check-first idiom. */
function bunFileNames(root: Node): ReadonlySet<string> {
  const names = new Set<string>();
  const walk = (node: Node): void => {
    if (TYPE_ONLY.has(node.type)) return;
    if (node.type === 'VariableDeclarator') {
      const id = node.id as Node | undefined;
      const init = node.init as Node | undefined;
      if (id?.type === 'Identifier' && isNode(init) && isBunFileCall(init)) names.add(String(id.name));
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'type' || key === 'start' || key === 'end') continue;
      if (Array.isArray(value)) {
        for (const item of value) if (isNode(item)) walk(item);
      } else if (isNode(value)) walk(value);
    }
  };
  walk(root);
  return names;
}

/** Every counted use and every rebinding in one file's text. */
export function scanSource(fileName: string, text: string, rules: ReadonlySet<Rule>): FileScan {
  const parsed = parseSync(fileName, text, { lang: 'ts', sourceType: 'module' });
  if (parsed.errors.length > 0)
    return { hits: [], aliases: [], unparsable: parsed.errors[0]?.message ?? 'parse error' };
  const lineStarts = [0];
  for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) lineStarts.push(at + 1);
  const lineOf = (offset: number): number => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if ((lineStarts[middle] ?? 0) <= offset) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  };
  const hits: Hit[] = [];
  const aliases: { line: number; text: string }[] = [];
  /** Calls that are straight away `.get()`: one row, whatever the statement. */
  const oneRow = new Set<number>();
  /** Names bound to `Bun.file(…)`, collected before the walk so every use of one is seen. */
  let bunFiles: ReadonlySet<string> = new Set();
  const hit = (rule: Rule, node: Node): void => {
    if (rules.has(rule))
      hits.push({ rule, line: lineOf(node.start), text: text.slice(node.start, Math.min(node.end, node.start + 60)) });
  };
  const alias = (node: Node): void => {
    aliases.push({ line: lineOf(node.start), text: text.slice(node.start, node.end) });
  };

  const onCall = (node: Node): void => {
    const callee = node.callee as Node | undefined;
    if (callee === undefined) return;
    const args = (node.arguments as unknown[] | undefined) ?? [];
    const name = lastName(callee);
    if (callee.type === 'MemberExpression' && staticName(callee.property) === 'get' && isNode(callee.object))
      oneRow.add(callee.object.start);
    if (name !== undefined && WALK_NAMES.has(name)) hit('walk', node);
    else if (name !== undefined && READ_NAMES.has(name)) hit('whole-read', node);
    if (callee.type !== 'MemberExpression') {
      if (name === 'defineState') onDefineState(node, args);
      return;
    }
    const object = callee.object as Node | undefined;
    // A collection of a store read whole: `state.list(file)`, `kernel.state.records(file)`.
    // `entries` is the store's directory listing; `lines` streams a whole journal.
    if (lastName(object) === 'state') {
      if (name === 'list' || name === 'entries') hit('walk', node);
      else if (name === 'records' || name === 'lines') hit('whole-read', node);
    }
    // `Bun.file(path).text()` and its siblings take the whole file, also through a name bound to `Bun.file(path)`.
    if (
      name !== undefined &&
      FILE_BODY_METHODS.has(name) &&
      isNode(object) &&
      (isBunFileCall(object) || (object.type === 'Identifier' && bunFiles.has(String(object.name))))
    )
      hit('whole-read', node);
    if (name !== undefined && SQL_METHODS.has(name)) {
      const sql = sqlText(args[0]);
      if (sql !== undefined && !oneRow.has(node.start) && isUnlimitedSelect(sql)) hit('sqlite', node);
    }
  };

  const onDefineState = (node: Node, args: readonly unknown[]): void => {
    const spec = args[0];
    if (!isNode(spec) || spec.type !== 'ObjectExpression') return;
    const props = ((spec.properties as Node[] | undefined) ?? []).filter(property => property.type === 'Property');
    const named = (key: string): Node | undefined => props.find(property => staticName(property.key) === key);
    if (staticName(named('store')?.value) === 'json' && named('maxBytes') === undefined) hit('json-state', node);
  };

  const onNew = (node: Node): void => {
    if (staticName(node.callee) === 'Glob' || lastName(node.callee) === 'Glob') hit('walk', node);
  };

  const visit = (node: Node): void => {
    if (TYPE_ONLY.has(node.type)) return;
    if (node.type === 'ImportSpecifier') {
      const imported = staticName(node.imported);
      if (imported !== undefined && COUNTED_NAMES.has(imported) && staticName(node.local) !== imported) alias(node);
      return;
    }
    if (node.type === 'VariableDeclarator') {
      // `const ls = readdir`, `const read = fs.readFile`: the function itself, not a call, bound to a new name.
      const init = node.init as Node | undefined;
      const initName = isNode(init) && init.type !== 'CallExpression' ? lastName(init) : undefined;
      if (initName !== undefined && COUNTED_NAMES.has(initName) && isNode(init)) alias(init);
    }
    if (node.type === 'ObjectPattern') {
      for (const property of (node.properties as Node[] | undefined) ?? []) {
        if (property.type !== 'Property') continue;
        const key = staticName(property.key);
        const value = property.value as Node | undefined;
        const bound = value?.type === 'AssignmentPattern' ? (value.left as Node | undefined) : value;
        if (key !== undefined && COUNTED_NAMES.has(key) && !(bound?.type === 'Identifier' && bound.name === key))
          alias(property);
      }
    }
    if (node.type === 'CallExpression') onCall(node);
    else if (node.type === 'NewExpression') onNew(node);
    for (const [key, value] of Object.entries(node)) {
      if (key === 'type' || key === 'start' || key === 'end') continue;
      if (Array.isArray(value)) {
        for (const item of value) if (isNode(item)) visit(item);
      } else if (isNode(value)) visit(value);
    }
  };
  bunFiles = bunFileNames(parsed.program as unknown as Node);
  visit(parsed.program as unknown as Node);
  return { hits, aliases };
}

function trackedFiles(root: string, scopes: readonly string[]): readonly string[] {
  const listed = Bun.spawnSync(['git', 'ls-files', '--', ...scopes], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
  if (listed.exitCode !== 0) {
    console.error(`❌ git ls-files failed: ${listed.stderr.toString()}`);
    process.exit(2);
  }
  return listed.stdout
    .toString()
    .split('\n')
    .filter(path => path.endsWith('.ts') && isProduct(path));
}

/** `<path>::<rule>` → count, over the whole repository's scopes. Exits 2 on a file that will not parse. */
export function countRepository(root: string): {
  readonly counts: ReadonlyMap<string, number>;
  readonly lines: ReadonlyMap<string, readonly number[]>;
  readonly aliases: readonly string[];
} {
  const counts = new Map<string, number>();
  const lines = new Map<string, number[]>();
  const aliases: string[] = [];
  const daemon = new Set(trackedFiles(root, DAEMON_SCOPES));
  const defs = new Set(trackedFiles(root, DEF_SCOPES));
  const daemonRules: ReadonlySet<Rule> = new Set(['walk', 'whole-read', 'sqlite']);
  for (const path of new Set([...daemon, ...defs])) {
    let source: string;
    try {
      source = readFileSync(resolve(root, path), 'utf8');
    } catch {
      continue; // Deleted in the working tree but still in the index: nothing there to count.
    }
    const rules = new Set<Rule>([
      ...(daemon.has(path) ? daemonRules : []),
      ...(defs.has(path) ? (['json-state'] as const) : []),
    ]);
    const scan = scanSource(path, source, rules);
    if (scan.unparsable !== undefined) {
      console.error(`❌ ${path} would not parse, so its unbounded reads cannot be counted: ${scan.unparsable}`);
      process.exit(2);
    }
    for (const found of scan.aliases) aliases.push(`  ${path}:${String(found.line)}: ${found.text}`);
    for (const found of scan.hits) {
      const key = `${path}::${found.rule}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      lines.set(key, [...(lines.get(key) ?? []), found.line]);
    }
  }
  return { counts, lines, aliases };
}

if (import.meta.main) {
  const root = resolve(process.argv[2] ?? '.');
  const { counts, lines, aliases } = countRepository(root);
  if (process.argv.includes('--print')) {
    for (const key of [...counts.keys()].sort()) console.log(`${String(counts.get(key))} ${key}`);
    process.exit(0);
  }
  let ledgerText: string;
  try {
    ledgerText = readFileSync(resolve(root, LEDGER), 'utf8');
  } catch {
    console.error(`❌ the unbounded-read ledger is missing: ${LEDGER}`);
    process.exit(2);
  }
  const { allowed, malformed } = parseLedger(ledgerText);
  if (malformed.length > 0) {
    console.error(`❌ ${LEDGER} has malformed lines:\n${malformed.map(line => `  ${line}`).join('\n')}`);
    process.exit(2);
  }
  if (aliases.length > 0) {
    console.error(
      `❌ a counted function is bound to another name, which this gate cannot follow:\n${aliases.join('\n')}`,
    );
    console.error('\nCall it by its own name, so every use is counted.');
    process.exit(1);
  }
  const drift: string[] = [];
  for (const key of [...new Set([...counts.keys(), ...allowed.keys()])].sort()) {
    const found = counts.get(key) ?? 0;
    const permitted = allowed.get(key) ?? 0;
    if (found > permitted) {
      drift.push(
        `  ${key}: ${String(found)} found, the ledger allows ${String(permitted)} (at line ${(lines.get(key) ?? []).join(', ')})`,
      );
    } else if (found < permitted) {
      drift.push(`  ${key}: ${String(found)} left, the ledger still says ${String(permitted)} — lower it`);
    }
  }
  if (drift.length > 0) {
    console.error(`❌ unbounded reads in daemon code do not match ${LEDGER}:\n${drift.join('\n')}`);
    console.error(`
The daemon's main thread answers every client, and a read that grows with history (a whole folder or collection,
a whole file, a json document with no maxBytes, a query with no LIMIT) costs more every day. Read one page: an index,
a cursor, a bounded tail or a LIMIT. If it truly cannot be bounded (boot, a bounded folder, a one-row table), add or
adjust its ledger line with the reason.`);
    process.exit(1);
  }
  const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
  console.log(`✅ daemon code holds exactly the unbounded reads its ledger declares (${String(total)} uses)`);
}
