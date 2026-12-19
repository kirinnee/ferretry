/**
 * The never-block counters: every place daemon code can read more than a page, by PARSING it (CORE-8).
 *
 * WHY. The daemon's one main thread answers every client, and a list that walks a whole store, a read that takes a whole
 * file, a json document with no size cap or a sqlite query with no LIMIT costs more with every day of history. Each is
 * cheap on a test home and an outage on the owner's (10k ferrets, 8,400 tasks, 66k transcripts). `no-sync-io` already
 * counts the calls that block the thread; this counts the ones that GROW. A new one must be declared with its reason,
 * so adding it is a decision a reviewer sees, never an accident.
 *
 * WHAT COUNTS (five rules, each a count per file in the ledger):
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
 *   unmarked-write  a route declaration `route('POST|PUT|PATCH|DELETE /…', descriptor)` (also `taskRoute` and `ferretRead`, the
 *               wrappers that pass the key through) whose descriptor declares neither `idempotent: { windowHours, reconcile }`
 *               nor `naturallyIdempotent: <reason>` (kernel contract route.ts): a write that, repeated after a lost answer or
 *               a retry, has no stated rule. It fails closed on BOTH halves of the declaration. The descriptor is read through an
 *               object literal, a const bound in the same file and `...spread` of either; one it cannot follow counts as
 *               unmarked. The KEY is read through a string, a same-file const, a relative import of an `export const` (followed
 *               through `export { K } from` / `export * from` a few hops) and a template or `+` head; a key it cannot read counts
 *               as a write, unless it is the parameter of a function named like a route call (`taskRoute(key, …)`, judged at its
 *               call sites) or its head says GET/HEAD. A route call through a namespace import (`m.route(…)`) counts like a bare
 *               one. A wrapper that makes two routes from one call (`taskRoute`) is one hit.
 *               GAP: `memberRoute` is another table with no mark field in the contract yet, so member WRITES (join, unlock,
 *               passkeys: 6 routes today) have no repeat rule and are NOT counted here. That is a gap, not a clearance.
 *
 * The first three read daemon halves and the kernel host (the code that serves requests); `json-state` and
 * `unmarked-write` read every non-test package file, because a state def and a route declaration live in a contract
 * or a manifest, not in a daemon.
 *
 * WHAT IS REFUSED OUTRIGHT. Binding a counted function to ANOTHER NAME (`import { readdir as ls }`,
 * `const { readdir: ls } = fs`, `const ls = readdir`, `const read = fs.readFile`) and the same for the route calls
 * (`route`, `taskRoute`, `ferretRead`, `memberRoute`): every later call of the new name would be invisible to the count. A route that declares BOTH `idempotent` and `naturallyIdempotent` is refused too
 * (a route names one, never both): that is a contradiction, not a count, so no ledger line can allow it.
 *
 * THE LEDGER: one file PER PACKAGE, `<package>/unbounded-ledger.txt` (a package's own folder, so a PR that touches its own
 * package's ledger touches no shared file, and One Folder does not count it as an outside file). A line is
 * `<count> <path>::<rule>  # <class>: <why it may stay>` and is EXACT BOTH WAYS, like the sync-IO ledger: more fails (a new
 * unbounded read) and fewer fails too (lower the line), so the files together are the true inventory, which only ever
 * shrinks. A line lives only in the ledger of the package that owns its path (`packages/core/<id>`, `packages/plugins/<id>`,
 * `packages/<name>`): one in another file, or for a path no package owns, is refused with a sentence saying where it goes.
 * Never raise a line to make CI pass: bound the read (an index and a cursor, a bounded tail, a LIMIT, a maxBytes) or say on
 * its line why it cannot grow.
 *
 *   Classes (the word after `#`):
 *   today    counted when the gate was built (CORE-8, 2026-12-08; unmarked-write: CORE-8b, 2026-12-09). Not reviewed per site; the
 *            PR that bounds one lowers its line (Find CORE-9…18 and the ferret index CORE-21 retire most walks; CORE-1b's cap
 *            retires json-state).
 *   bounded  a read kept on purpose, with the bound named on its line.
 *
 * An `unmarked-write` line shrinks when its route gets `idempotent: { windowHours, reconcile }` (needs a receipt: CORE-6b) or
 * `naturallyIdempotent: <reason>` (a repeat is harmless: say why). A NEW write route is never ledgered: it carries a mark.
 *
 * Usage: `bun scripts/validate/no-unbounded.ts <repo root> [--print]` (`--print` writes today's counts as ledger lines);
 * exits 0 clean, 1 a violation, 2 a broken gate.
 */
import { readFileSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import { parseSync } from 'oxc-parser';
import { parseLedger } from './no-sync-io.ts';

/** The ledger file's name; one sits in each package's own folder. */
export const LEDGER_FILE = 'unbounded-ledger.txt';
const LEDGER_SCOPE = ':(glob)packages/**/unbounded-ledger.txt';

/** The package folder that owns a repo-relative path (`packages/core/<id>`, `packages/plugins/<id>`, `packages/<name>`); undefined outside every package. */
export function packageOf(path: string): string | undefined {
  const parts = path.split('/');
  if (parts[0] !== 'packages') return undefined;
  const depth = parts[1] === 'core' || parts[1] === 'plugins' ? 3 : 2;
  return parts.length > depth ? parts.slice(0, depth).join('/') : undefined;
}

export interface LedgerFile {
  /** Repo-relative path of the ledger file. */
  readonly path: string;
  readonly text: string;
}

/** Every package's ledger read together: the allowed counts, malformed lines, and each line filed under the wrong package. */
export function readLedgers(files: readonly LedgerFile[]): {
  readonly allowed: ReadonlyMap<string, number>;
  readonly malformed: readonly string[];
  readonly misfiled: readonly string[];
} {
  const allowed = new Map<string, number>();
  const malformed: string[] = [];
  const misfiled: string[] = [];
  for (const file of files) {
    const parsed = parseLedger(file.text);
    malformed.push(...parsed.malformed.map(line => `${file.path} ${line}`));
    for (const [key, count] of parsed.allowed) {
      const path = key.split('::')[0] ?? '';
      const owner = packageOf(path);
      if (owner === undefined)
        misfiled.push(
          `  ${file.path}: ${key} belongs to no package, so no ledger can hold it (a ledger line names a file under packages/)`,
        );
      else if (`${owner}/${LEDGER_FILE}` !== file.path)
        misfiled.push(
          `  ${file.path}: ${key} belongs in ${owner}/${LEDGER_FILE}, the ledger of the package that owns that file`,
        );
      else allowed.set(key, (allowed.get(key) ?? 0) + count);
    }
  }
  return { allowed, malformed, misfiled };
}

export type Rule = 'walk' | 'whole-read' | 'sqlite' | 'json-state' | 'unmarked-write';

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
/** Calls that declare a route from `(key, descriptor)`: the kernel's `route` and the two wrappers that pass the key on. */
// `memberRoute` is left out of the count on purpose (header GAP): MemberRouteDescriptor has no `idempotent` field to ask for.
const ROUTE_CALLS: ReadonlySet<string> = new Set(['route', 'taskRoute', 'ferretRead']);
/** Names that may not be bound to another name: the counted functions and every route call, `memberRoute` included. */
const ALIAS_NAMES: ReadonlySet<string> = new Set([...COUNTED_NAMES, ...ROUTE_CALLS, 'memberRoute']);
const WRITE_KEY = /^(POST|PUT|PATCH|DELETE) \//u;
/** A key head that is surely a read: only then may a key with a hole in it be skipped. */
const READ_HEAD = /^(GET|HEAD) /u;
/** How many `export … from` hops an imported key is followed through. */
const EXPORT_HOPS = 4;

/** Reads a repo-relative file's text, or `undefined` when it is not there. */
export type SourceReader = (path: string) => string | undefined;
/** The string an imported name spells: `(importing file, specifier, imported name)` → its literal, or `undefined`. */
export type KeyResolver = (from: string, specifier: string, name: string) => string | undefined;

export interface Hit {
  readonly rule: Rule;
  readonly line: number;
  readonly text: string;
}

export interface FileScan {
  readonly hits: readonly Hit[];
  readonly aliases: readonly { readonly line: number; readonly text: string }[];
  /** Route declarations that name both `idempotent` and `naturallyIdempotent`. */
  readonly bothMarks: readonly { readonly line: number; readonly text: string }[];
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

/** What a route descriptor says about repeating: which marks it names, and whether some of it could not be read. */
interface Marks {
  readonly idempotent: boolean;
  readonly natural: boolean;
  readonly unknown: boolean;
}
const NO_MARKS: Marks = { idempotent: false, natural: false, unknown: false };

/** Every `const name = <init>` in the file by name; a name declared twice maps to `null` (cannot be followed). */
function constBindings(root: Node): ReadonlyMap<string, Node | null> {
  const bound = new Map<string, Node | null>();
  const walk = (node: Node): void => {
    if (TYPE_ONLY.has(node.type)) return;
    if (node.type === 'VariableDeclarator') {
      const id = node.id as Node | undefined;
      const init = node.init as Node | undefined;
      if (id?.type === 'Identifier' && isNode(init)) {
        const name = String(id.name);
        bound.set(name, bound.has(name) ? null : init);
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'type' || key === 'start' || key === 'end') continue;
      if (Array.isArray(value)) {
        for (const item of value) if (isNode(item)) walk(item);
      } else if (isNode(value)) walk(value);
    }
  };
  walk(root);
  return bound;
}

const WRAPPERS: ReadonlySet<string> = new Set(['TSAsExpression', 'TSSatisfiesExpression', 'ParenthesizedExpression']);
const unwrap = (node: Node): Node => {
  let at = node;
  while (WRAPPERS.has(at.type) && isNode(at.expression)) at = at.expression;
  return at;
};

/** The leading text of a key that has a hole in it: `\`POST /v1/${id}\`` → `'POST /v1/'`, `'POST ' + p` → `'POST '`. */
function keyHead(node: unknown): string | undefined {
  if (!isNode(node)) return undefined;
  const at = unwrap(node);
  if (at.type === 'Literal' && typeof at.value === 'string') return at.value;
  if (at.type === 'TemplateLiteral') {
    const cooked = ((at.quasis as Node[] | undefined)?.[0]?.value as { cooked?: unknown } | undefined)?.cooked;
    return typeof cooked === 'string' ? cooked : undefined;
  }
  if (at.type === 'BinaryExpression' && at.operator === '+') return keyHead(at.left);
  return undefined;
}

/** A first argument shaped like a route key: a string, template or `+` concatenation that starts `METHOD …` (not `context.route('**'`). */
const isKeyShaped = (node: unknown): boolean => /^[A-Z]+ /u.test(keyHead(node) ?? '');

/** Whether an expression mentions one of the names (a wrapper's parameters): `key`, `formerPath(key)`. */
function mentions(node: unknown, names: readonly string[]): boolean {
  if (!isNode(node)) return false;
  if (node.type === 'Identifier') return names.includes(String(node.name));
  for (const [key, value] of Object.entries(node)) {
    if (key === 'type' || key === 'start' || key === 'end') continue;
    if (Array.isArray(value) ? value.some(item => mentions(item, names)) : mentions(value, names)) return true;
  }
  return false;
}

/** The resolver over a set of files: reads and parses each once, and follows `export const`, `export { K } from` and `export * from`. */
export function makeKeyResolver(read: SourceReader): KeyResolver {
  const parsedFiles = new Map<string, { program: Node; bound: ReadonlyMap<string, Node | null> } | null>();
  const load = (path: string): { program: Node; bound: ReadonlyMap<string, Node | null> } | null => {
    const known = parsedFiles.get(path);
    if (known !== undefined) return known;
    const source = read(path);
    let loaded: { program: Node; bound: ReadonlyMap<string, Node | null> } | null = null;
    if (source !== undefined) {
      const parsed = parseSync(path, source, { lang: 'ts', sourceType: 'module' });
      if (parsed.errors.length === 0) {
        const program = parsed.program as unknown as Node;
        loaded = { program, bound: constBindings(program) };
      }
    }
    parsedFiles.set(path, loaded);
    return loaded;
  };
  /** The file a relative specifier names: `./x.ts`, `./x` (→ `./x.ts`) or `./x` (→ `./x/index.ts`). */
  const locate = (from: string, specifier: string): string | undefined => {
    if (!specifier.startsWith('.')) return undefined;
    const base = posix.normalize(posix.join(posix.dirname(from), specifier));
    const candidates = base.endsWith('.ts') ? [base] : [`${base}.ts`, posix.join(base, 'index.ts')];
    return candidates.find(candidate => load(candidate) !== null);
  };
  const exported = (file: string, name: string, hops: number): string | undefined => {
    const loaded = load(file);
    if (loaded === null || hops < 0) return undefined;
    for (const statement of (loaded.program.body as Node[] | undefined) ?? []) {
      if (statement.type === 'ExportNamedDeclaration') {
        const declaration = statement.declaration as Node | undefined;
        if (declaration?.type === 'VariableDeclaration') {
          for (const declarator of (declaration.declarations as Node[] | undefined) ?? []) {
            const id = declarator.id as Node | undefined;
            const init = declarator.init as Node | undefined;
            if (id?.type === 'Identifier' && id.name === name && isNode(init)) return staticName(unwrap(init));
          }
        }
        for (const specifier of (statement.specifiers as Node[] | undefined) ?? []) {
          if (staticName(specifier.exported) !== name) continue;
          const local = staticName(specifier.local);
          const source = isNode(statement.source) ? staticName(statement.source) : undefined;
          if (local === undefined) return undefined;
          if (source === undefined) {
            const init = loaded.bound.get(local);
            return isNode(init) ? staticName(unwrap(init)) : undefined;
          }
          const target = locate(file, source);
          return target === undefined ? undefined : exported(target, local, hops - 1);
        }
      } else if (statement.type === 'ExportAllDeclaration' && !isNode(statement.exported)) {
        const source = isNode(statement.source) ? staticName(statement.source) : undefined;
        const target = source === undefined ? undefined : locate(file, source);
        const found = target === undefined ? undefined : exported(target, name, hops - 1);
        if (found !== undefined) return found;
      }
    }
    return undefined;
  };
  return (from, specifier, name) => {
    const target = locate(from, specifier);
    return target === undefined ? undefined : exported(target, name, EXPORT_HOPS);
  };
}

/** A string a node spells, through `as const` and a same-file const: `'POST /v1/x'`, `const KEY = 'POST /v1/x'`. */
function routeKeyText(node: unknown, bound: ReadonlyMap<string, Node | null>): string | undefined {
  if (!isNode(node)) return undefined;
  const at = unwrap(node);
  const direct = staticName(at);
  if (at.type !== 'Identifier') return direct;
  const init = bound.get(String(at.name));
  return isNode(init) ? staticName(unwrap(init)) : undefined;
}

/** The repeat marks a descriptor names, following object literals, same-file consts and `...spread` of either. */
function marksOf(node: unknown, bound: ReadonlyMap<string, Node | null>, depth = 0): Marks {
  if (!isNode(node) || depth > 8) return { ...NO_MARKS, unknown: true };
  const at = unwrap(node);
  if (at.type === 'Identifier') return marksOf(bound.get(String(at.name)), bound, depth + 1);
  if (at.type !== 'ObjectExpression') return { ...NO_MARKS, unknown: true };
  let marks = NO_MARKS;
  for (const property of (at.properties as Node[] | undefined) ?? []) {
    if (property.type === 'SpreadElement') {
      const inner = marksOf(property.argument, bound, depth + 1);
      marks = {
        idempotent: marks.idempotent || inner.idempotent,
        natural: marks.natural || inner.natural,
        unknown: marks.unknown || inner.unknown,
      };
    } else if (property.type === 'Property') {
      const key = property.computed === true ? undefined : staticName(property.key);
      if (key === 'idempotent') marks = { ...marks, idempotent: true };
      else if (key === 'naturallyIdempotent') marks = { ...marks, natural: true };
    }
  }
  return marks;
}

/** The parameter names of a function that is named like a route call (`function taskRoute(key, …)`, `const ferretRead = (key, …) =>`). */
function routeWrapperParams(node: Node): readonly string[] {
  let name: string | undefined;
  let fn: Node | undefined;
  if (node.type === 'FunctionDeclaration') {
    name = staticName(node.id);
    fn = node;
  } else if (node.type === 'VariableDeclarator') {
    const init = node.init as Node | undefined;
    if (isNode(init) && (init.type === 'ArrowFunctionExpression' || init.type === 'FunctionExpression')) {
      name = staticName(node.id);
      fn = init;
    }
  }
  if (name === undefined || !ROUTE_CALLS.has(name) || fn === undefined) return [];
  const names: string[] = [];
  for (const param of (fn.params as Node[] | undefined) ?? []) {
    const target = param.type === 'AssignmentPattern' ? (param.left as Node | undefined) : param;
    if (target?.type === 'Identifier') names.push(String(target.name));
  }
  return names;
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
export function scanSource(
  fileName: string,
  text: string,
  rules: ReadonlySet<Rule>,
  resolveKey?: KeyResolver,
): FileScan {
  const parsed = parseSync(fileName, text, { lang: 'ts', sourceType: 'module' });
  if (parsed.errors.length > 0)
    return { hits: [], aliases: [], bothMarks: [], unparsable: parsed.errors[0]?.message ?? 'parse error' };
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
  const bothMarks: { line: number; text: string }[] = [];
  /** Calls that are straight away `.get()`: one row, whatever the statement. */
  const oneRow = new Set<number>();
  /** Names bound to `Bun.file(…)`, collected before the walk so every use of one is seen. */
  let bunFiles: ReadonlySet<string> = new Set();
  /** Same-file consts, for a route's key and descriptor that are named rather than written in the call. */
  let bound: ReadonlyMap<string, Node | null> = new Map();
  /** `import { K } from './rel'` by local name, and the local names of `import * as m`. */
  const imported = new Map<string, { readonly source: string; readonly name: string }>();
  const namespaces = new Set<string>();
  for (const statement of ((parsed.program as unknown as Node).body as Node[] | undefined) ?? []) {
    if (statement.type !== 'ImportDeclaration') continue;
    const source = isNode(statement.source) ? staticName(statement.source) : undefined;
    if (source === undefined) continue;
    for (const specifier of (statement.specifiers as Node[] | undefined) ?? []) {
      const local = staticName(specifier.local);
      if (local === undefined) continue;
      if (specifier.type === 'ImportNamespaceSpecifier') namespaces.add(local);
      else if (specifier.type === 'ImportSpecifier') {
        const name = staticName(specifier.imported);
        if (name !== undefined) imported.set(local, { source, name });
      }
    }
  }
  /** Parameter names of the function being walked when it is named like a route call: their keys are judged at its call sites. */
  const wrapperParams: string[] = [];
  const hit = (rule: Rule, node: Node): void => {
    if (rules.has(rule))
      hits.push({ rule, line: lineOf(node.start), text: text.slice(node.start, Math.min(node.end, node.start + 60)) });
  };
  /** A key spelled in the file, or by a relative import of an `export const`. */
  const keyOf = (node: unknown): string | undefined => {
    const direct = routeKeyText(node, bound);
    if (direct !== undefined || resolveKey === undefined || !isNode(node)) return direct;
    const at = unwrap(node);
    const from = at.type === 'Identifier' && !bound.has(String(at.name)) ? imported.get(String(at.name)) : undefined;
    return from === undefined ? undefined : resolveKey(fileName, from.source, from.name);
  };
  const alias = (node: Node): void => {
    aliases.push({ line: lineOf(node.start), text: text.slice(node.start, node.end) });
  };

  const onCall = (node: Node): void => {
    const callee = node.callee as Node | undefined;
    if (callee === undefined) return;
    const args = (node.arguments as unknown[] | undefined) ?? [];
    const name = lastName(callee);
    if (name !== undefined && ROUTE_CALLS.has(name) && args.length >= 2) {
      if (callee.type === 'Identifier') onRouteDecl(node, args);
      else if (callee.type === 'MemberExpression' && callee.computed !== true) {
        // `m.route(key, d)`: a namespace import's member, or any member given a key-shaped string, is a route call.
        const object = callee.object as Node | undefined;
        const viaNamespace = object?.type === 'Identifier' && namespaces.has(String(object.name));
        if (viaNamespace || isKeyShaped(args[0]) || keyOf(args[0]) !== undefined) onRouteDecl(node, args);
      }
    }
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

  /**
   * `route('POST /v1/x', descriptor)`: a write needs exactly one repeat mark. A key this cannot read is a write (fails closed),
   * except a wrapper's own parameter (judged at the wrapper's call sites) and a key whose head says GET/HEAD.
   */
  const onRouteDecl = (node: Node, args: readonly unknown[]): void => {
    const key = keyOf(args[0]);
    if (key !== undefined) {
      if (!WRITE_KEY.test(key)) return;
    } else {
      const head = keyHead(args[0]);
      if (head !== undefined && READ_HEAD.test(head)) return;
      // A key made only from a wrapper's own parameter (`key`, `formerPath(key)`) is judged at the wrapper's call sites.
      if ((head === undefined || head === '') && mentions(args[0], wrapperParams)) return;
    }
    const marks = marksOf(args[1], bound);
    // A spread that could not be read may carry either mark: with an explicit one beside it, the route may name both.
    const both = (marks.idempotent && marks.natural) || (marks.unknown && (marks.idempotent || marks.natural));
    if (both)
      bothMarks.push({ line: lineOf(node.start), text: text.slice(node.start, Math.min(node.end, node.start + 60)) });
    else if (!marks.idempotent && !marks.natural) hit('unmarked-write', node);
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
      const importedName = staticName(node.imported);
      if (importedName !== undefined && ALIAS_NAMES.has(importedName) && staticName(node.local) !== importedName)
        alias(node);
      return;
    }
    if (node.type === 'VariableDeclarator') {
      // `const ls = readdir`, `const read = fs.readFile`: the function itself, not a call, bound to a new name.
      const init = node.init as Node | undefined;
      const initName = isNode(init) && init.type !== 'CallExpression' ? lastName(init) : undefined;
      if (initName !== undefined && ALIAS_NAMES.has(initName) && isNode(init)) alias(init);
    }
    if (node.type === 'ObjectPattern') {
      for (const property of (node.properties as Node[] | undefined) ?? []) {
        if (property.type !== 'Property') continue;
        const key = staticName(property.key);
        const value = property.value as Node | undefined;
        const target = value?.type === 'AssignmentPattern' ? (value.left as Node | undefined) : value;
        if (key !== undefined && ALIAS_NAMES.has(key) && !(target?.type === 'Identifier' && target.name === key))
          alias(property);
      }
    }
    if (node.type === 'CallExpression') onCall(node);
    else if (node.type === 'NewExpression') onNew(node);
    const params = routeWrapperParams(node);
    wrapperParams.push(...params);
    for (const [key, value] of Object.entries(node)) {
      if (key === 'type' || key === 'start' || key === 'end') continue;
      if (Array.isArray(value)) {
        for (const item of value) if (isNode(item)) visit(item);
      } else if (isNode(value)) visit(value);
    }
    wrapperParams.length -= params.length;
  };
  bunFiles = bunFileNames(parsed.program as unknown as Node);
  bound = constBindings(parsed.program as unknown as Node);
  visit(parsed.program as unknown as Node);
  return { hits, aliases, bothMarks: rules.has('unmarked-write') ? bothMarks : [] };
}

function listTracked(root: string, scopes: readonly string[]): readonly string[] {
  const listed = Bun.spawnSync(['git', 'ls-files', '--', ...scopes], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
  if (listed.exitCode !== 0) {
    console.error(`❌ git ls-files failed: ${listed.stderr.toString()}`);
    process.exit(2);
  }
  return listed.stdout
    .toString()
    .split('\n')
    .filter(path => path !== '');
}

/** Tracked product TypeScript under the scopes. */
const trackedFiles = (root: string, scopes: readonly string[]): readonly string[] =>
  listTracked(root, scopes).filter(path => path.endsWith('.ts') && isProduct(path));

/** `<path>::<rule>` → count, over the whole repository's scopes. Exits 2 on a file that will not parse. */
export function countRepository(root: string): {
  readonly counts: ReadonlyMap<string, number>;
  readonly lines: ReadonlyMap<string, readonly number[]>;
  readonly aliases: readonly string[];
  readonly bothMarks: readonly string[];
} {
  const counts = new Map<string, number>();
  const lines = new Map<string, number[]>();
  const aliases: string[] = [];
  const bothMarks: string[] = [];
  const daemon = new Set(trackedFiles(root, DAEMON_SCOPES));
  const defs = new Set(trackedFiles(root, DEF_SCOPES));
  const daemonRules: ReadonlySet<Rule> = new Set(['walk', 'whole-read', 'sqlite']);
  const resolveKey = makeKeyResolver(path => {
    try {
      return readFileSync(resolve(root, path), 'utf8');
    } catch {
      return undefined;
    }
  });
  for (const path of new Set([...daemon, ...defs])) {
    let source: string;
    try {
      source = readFileSync(resolve(root, path), 'utf8');
    } catch {
      continue; // Deleted in the working tree but still in the index: nothing there to count.
    }
    const rules = new Set<Rule>([
      ...(daemon.has(path) ? daemonRules : []),
      ...(defs.has(path) ? (['json-state', 'unmarked-write'] as const) : []),
    ]);
    const scan = scanSource(path, source, rules, resolveKey);
    if (scan.unparsable !== undefined) {
      console.error(`❌ ${path} would not parse, so its unbounded reads cannot be counted: ${scan.unparsable}`);
      process.exit(2);
    }
    for (const found of scan.aliases) aliases.push(`  ${path}:${String(found.line)}: ${found.text}`);
    for (const found of scan.bothMarks) bothMarks.push(`  ${path}:${String(found.line)}: ${found.text}`);
    for (const found of scan.hits) {
      const key = `${path}::${found.rule}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      lines.set(key, [...(lines.get(key) ?? []), found.line]);
    }
  }
  return { counts, lines, aliases, bothMarks };
}

if (import.meta.main) {
  const root = resolve(process.argv[2] ?? '.');
  const { counts, lines, aliases, bothMarks } = countRepository(root);
  if (process.argv.includes('--print')) {
    for (const key of [...counts.keys()].sort()) console.log(`${String(counts.get(key))} ${key}`);
    process.exit(0);
  }
  const ledgerFiles: LedgerFile[] = [];
  for (const path of listTracked(root, [LEDGER_SCOPE])) {
    try {
      ledgerFiles.push({ path, text: readFileSync(resolve(root, path), 'utf8') });
    } catch {
      continue; // Deleted in the working tree but still in the index: nothing there to read.
    }
  }
  const { allowed, malformed, misfiled } = readLedgers(ledgerFiles);
  if (malformed.length > 0) {
    console.error(`❌ an unbounded-read ledger has malformed lines:\n${malformed.map(line => `  ${line}`).join('\n')}`);
    process.exit(2);
  }
  if (misfiled.length > 0) {
    console.error(`❌ unbounded-read ledger lines are in the wrong file:\n${misfiled.join('\n')}`);
    process.exit(1);
  }
  if (aliases.length > 0) {
    console.error(
      `❌ a counted function is bound to another name, which this gate cannot follow:\n${aliases.join('\n')}`,
    );
    console.error('\nCall it by its own name, so every use is counted.');
    process.exit(1);
  }
  if (bothMarks.length > 0) {
    console.error(
      `❌ a route declares both \`idempotent\` and \`naturallyIdempotent\`, and a route names one, never both:\n${bothMarks.join('\n')}`,
    );
    console.error(
      '\nKeep \`idempotent\` when the route needs a receipt, or \`naturallyIdempotent: <reason>\` when a repeat is harmless.',
    );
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
    console.error(
      `❌ unbounded reads and unmarked write routes do not match their package ledgers (<package>/${LEDGER_FILE}):\n${drift.join('\n')}`,
    );
    console.error(`
The daemon's main thread answers every client, and a read that grows with history (a whole folder or collection,
a whole file, a json document with no maxBytes, a query with no LIMIT) costs more every day. Read one page: an index,
a cursor, a bounded tail or a LIMIT. If it truly cannot be bounded (boot, a bounded folder, a one-row table), add or
adjust its ledger line with the reason.

An \`unmarked-write\` line is a write route (POST/PUT/PATCH/DELETE, also one whose key this gate cannot read) with no repeat rule:
declare \`idempotent: { windowHours, reconcile }\` or \`naturallyIdempotent: <reason>\` on the route itself, never a ledger line for a NEW route.`);
    process.exit(1);
  }
  const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
  console.log(`✅ daemon code holds exactly the unbounded reads its ledger declares (${String(total)} uses)`);
}
