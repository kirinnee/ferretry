#!/usr/bin/env bun
/**
 * prune-check: which files of a diet list may be deleted, for ONE package. Self-contained; run it from the repo root.
 *
 *   bun scripts/prune-check.ts <package dir> <list file> [workers=8] [bugs per file=15] [max bugs=2500]
 *   e.g. bun scripts/prune-check.ts packages/core/mailbox scripts/prune-lists/diet-mailbox.txt
 *
 * 1. Runs every unit test file of the package alone, with coverage (own-package lines only), at THIS commit.
 * 2. Takes the listed files, biggest first, whose own-package lines are all still run by a file that stays: "candidates".
 * 3. Plants small bugs on lines the candidates run, so EVERY candidate gets its share, and asks: does a file that stays catch it?
 *    If not, and a candidate does, that candidate goes back in (fewest lines put back for most bugs).
 *    A run that times out is "not caught", so slowness can only keep a file, never delete one.
 * 4. Prints one JSON line `PRUNE {...}` and the lists: DELETE, BACK, READ (runs no own-package line: judge by reading), KEPT.
 * It changes no file in the repo. It must be inside the repo tree so that `oxc-parser` resolves.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSync } from 'oxc-parser';

const [pkgArg, listPath, workersArg = '8', perFileArg = '15', maxArg = '2500'] = process.argv.slice(2);
if (pkgArg === undefined || listPath === undefined)
  throw new Error('usage: prune-check.ts <package dir> <list> [workers] [bugs per file] [max]');
const pkg = pkgArg.replace(/\/$/u, '');
const WORKERS = Number(workersArg);
const PER_FILE = Number(perFileArg);
const MAX = Number(maxArg);
const TMP = mkdtempSync(join(tmpdir(), 'prune-check-'));
const OFFLINE = {
  FY_MODEL_CATALOG: 'off',
  FY_LOCAL_MODELS: 'off',
  FY_RELAY_DIRECTORY_ORIGIN: 'off',
  FY_UPDATE_CHECK: 'off',
};
const baseConfig = readFileSync('bunfig.unit.toml', 'utf8');

const pool = async <T>(items: readonly T[], run: (item: T, worker: number) => Promise<void>): Promise<void> => {
  let next = 0;
  await Promise.all(
    Array.from({ length: WORKERS }, async (_, worker) => {
      for (;;) {
        const item = items[next];
        next += 1;
        if (item === undefined) return;
        await run(item, worker);
      }
    }),
  );
};

interface TestFile {
  readonly file: string;
  readonly lines: number;
  readonly ms: number;
  readonly runs: ReadonlyMap<string, ReadonlySet<number>>;
}

// 1. Coverage of every unit test file, alone.
const files = [...new Bun.Glob(`${pkg}/tests/unit/**/*.test.{ts,tsx}`).scanSync('.')].sort();
const isProduct = (path: string): boolean =>
  path.startsWith(`${pkg}/`) && !path.includes('/tests/') && !path.includes('/testing/') && existsSync(path);
const tests: TestFile[] = [];
const broken: string[] = [];
await pool(files, async (file, worker) => {
  const dir = join(TMP, `cov${worker}`);
  mkdirSync(dir, { recursive: true });
  const config = join(dir, 'bunfig.toml');
  writeFileSync(config, baseConfig.replace(/^coverageDir = .*$/mu, `coverageDir = "${dir}"`));
  const lcov = join(dir, 'lcov.info');
  rmSync(lcov, { force: true });
  const started = performance.now();
  const child = Bun.spawn(
    ['nice', '-n', '10', 'timeout', '180', 'bun', 'test', `--config=${config}`, '--coverage', file],
    {
      stdout: 'ignore',
      stderr: 'ignore',
      env: { ...process.env, ...OFFLINE },
    },
  );
  if ((await child.exited) !== 0) {
    broken.push(file);
    return;
  }
  const runs = new Map<string, Set<number>>();
  let source = '';
  if (existsSync(lcov))
    for (const line of readFileSync(lcov, 'utf8').split('\n')) {
      if (line.startsWith('SF:')) source = line.slice(3).replace(`${process.cwd()}/`, '');
      else if (line.startsWith('DA:') && isProduct(source)) {
        const [at, hits] = line.slice(3).split(',');
        if (hits !== '0') runs.set(source, (runs.get(source) ?? new Set()).add(Number(at)));
      }
    }
  tests.push({ file, lines: readFileSync(file, 'utf8').split('\n').length, ms: performance.now() - started, runs });
});

// 2. The candidates: listed files whose every own-package line a file that stays still runs.
const listed = new Set(
  readFileSync(listPath, 'utf8')
    .split('\n')
    .map(line => line.split('\t')[0]?.trim() ?? '')
    .filter(path => path.startsWith(`${pkg}/`)),
);
const count = new Map<string, number>();
const keysOf = (test: TestFile): string[] =>
  [...test.runs].flatMap(([file, lines]) => [...lines].map(line => `${file}:${line}`));
for (const test of tests) for (const key of keysOf(test)) count.set(key, (count.get(key) ?? 0) + 1);
const candidates = new Set<string>();
const read: string[] = [];
const lineKept: string[] = [];
for (const test of tests.filter(each => listed.has(each.file)).sort((a, b) => b.lines - a.lines)) {
  const keys = keysOf(test);
  if (keys.length === 0) read.push(test.file);
  else if (keys.every(key => (count.get(key) ?? 0) > 1)) {
    candidates.add(test.file);
    for (const key of keys) count.set(key, (count.get(key) ?? 0) - 1);
  } else lineKept.push(test.file);
}
const dropped = tests.filter(test => candidates.has(test.file));
const staying = tests.filter(test => !candidates.has(test.file));

// 3. Small bugs on the lines the candidates run.
interface Bug {
  readonly file: string;
  readonly from: number;
  readonly to: number;
  readonly text: string;
  readonly line: number;
  readonly kind: string;
}
const FLIP: Readonly<Record<string, string>> = {
  '===': '!==',
  '!==': '===',
  '<': '<=',
  '<=': '<',
  '>': '>=',
  '>=': '>',
  '&&': '||',
  '||': '&&',
  '??': '&&',
  '+': '-',
  '-': '+',
};
const bugsOf = (file: string): Bug[] => {
  const text = readFileSync(file, 'utf8');
  const starts = [0];
  for (let at = 0; at < text.length; at += 1) if (text[at] === '\n') starts.push(at + 1);
  const lineOf = (offset: number): number => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if ((starts[middle] ?? 0) <= offset) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  };
  const bugs: Bug[] = [];
  const add = (from: number, to: number, by: string, kind: string): void => {
    bugs.push({ file, from, to, text: by, line: lineOf(from), kind });
  };
  // biome-ignore lint/suspicious/noExplicitAny: the parser's tree is untyped here
  const walk = (node: any): void => {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const each of node) walk(each);
      return;
    }
    const type = node.type as string | undefined;
    if (type === 'ImportDeclaration') return;
    if (
      type?.startsWith('TS') === true &&
      !['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression'].includes(type)
    )
      return;
    if ((type === 'BinaryExpression' || type === 'LogicalExpression') && FLIP[node.operator] !== undefined) {
      const at = text.slice(node.left.end, node.right.start).indexOf(node.operator);
      if (at >= 0) add(node.left.end + at, node.left.end + at + node.operator.length, FLIP[node.operator] ?? '', 'op');
    }
    if (type === 'IfStatement' || type === 'ConditionalExpression')
      add(node.test.start, node.test.end, `!(${text.slice(node.test.start, node.test.end)})`, 'neg');
    // The literal pass (PRUNE_KINDS=literal): limits, names, tables and wording. Module paths and class names are left alone.
    if (type === 'ImportExpression') return;
    if (type === 'ExportAllDeclaration') return;
    if (type === 'JSXAttribute' && node.name?.name === 'className') return;
    if (type === 'Literal' && typeof node.value === 'number') add(node.start, node.end, String(node.value + 1), 'num');
    if (type === 'Literal' && typeof node.value === 'string')
      add(node.start, node.end, JSON.stringify(`${node.value}zz`), 'str');
    if (type === 'Literal' && typeof node.value === 'boolean') add(node.start, node.end, String(!node.value), 'bool');
    if (type === 'ExpressionStatement' && ['CallExpression', 'AwaitExpression'].includes(node.expression.type))
      add(node.start, node.end, ';', 'call');
    if (type === 'ReturnStatement' && node.argument)
      add(node.argument.start, node.argument.end, '(undefined as never)', 'ret');
    for (const key of Object.keys(node))
      if (
        !(type === 'ExportNamedDeclaration' && key === 'source') &&
        !['typeAnnotation', 'typeArguments', 'returnType', 'typeParameters'].includes(key)
      )
        walk(node[key]);
  };
  walk(parseSync(file, text).program.body);
  return bugs;
};
const runsLine = (test: TestFile, bug: Bug): boolean => test.runs.get(bug.file)?.has(bug.line) === true;
const order = (bug: Bug): number => Number(Bun.hash(`${bug.file}:${bug.from}:${bug.kind}`) % 1_000_000_007n);
const all = [...new Set(dropped.flatMap(test => [...test.runs.keys()]))]
  .flatMap(bugsOf)
  .filter(bug => (process.env['PRUNE_KINDS'] === 'literal') === ['num', 'str'].includes(bug.kind))
  .sort((a, b) => order(a) - order(b));
const picked = new Set<Bug>();
const checked = new Map<string, number>(dropped.map(test => [test.file, 0]));
// Every candidate gets its share: the files with the fewest possible bugs choose first, and a bug counts for each candidate that runs it.
const own = new Map(dropped.map(test => [test.file, all.filter(bug => runsLine(test, bug))]));
for (const test of [...dropped].sort((a, b) => (own.get(a.file)?.length ?? 0) - (own.get(b.file)?.length ?? 0)))
  for (const bug of own.get(test.file) ?? []) {
    if ((checked.get(test.file) ?? 0) >= PER_FILE || picked.size >= MAX) break;
    if (picked.has(bug)) continue;
    picked.add(bug);
    for (const each of dropped) if (runsLine(each, bug)) checked.set(each.file, (checked.get(each.file) ?? 0) + 1);
  }
const preload = join(TMP, 'bug.ts');
writeFileSync(
  preload,
  `import { plugin } from 'bun';
import { readFileSync } from 'node:fs';
const { BUG_FILE = '', BUG_FROM = '0', BUG_TO = '0', BUG_TEXT = '' } = process.env;
const escaped = BUG_FILE.replace(/[.*+?^$\{}()|[\\]\\\\]/g, '\\\\$&');
plugin({ name: 'planted-bug', setup(build) {
  build.onLoad({ filter: new RegExp(escaped + '$') }, () => {
    const text = readFileSync(BUG_FILE, 'utf8');
    return { contents: text.slice(0, Number(BUG_FROM)) + BUG_TEXT + text.slice(Number(BUG_TO)), loader: BUG_FILE.endsWith('x') ? 'tsx' : 'ts' };
  });
} });
`,
);
const bugConfig = join(TMP, 'bunfig.toml');
writeFileSync(bugConfig, baseConfig.replace('preload = [', `preload = ["${preload}", `));
if (!readFileSync(bugConfig, 'utf8').includes(preload))
  throw new Error('could not add the preload to bunfig.unit.toml');
/** Runs these files, with the bug planted or without one. */
const exitOf = async (group: readonly TestFile[], bug: Bug | undefined): Promise<number> => {
  const child = Bun.spawn(
    [
      'nice',
      '-n',
      '10',
      'timeout',
      '120',
      'bun',
      'test',
      '--bail',
      `--config=${bug === undefined ? 'bunfig.unit.toml' : bugConfig}`,
      ...group.map(test => test.file),
    ],
    {
      stdout: 'ignore',
      stderr: 'ignore',
      env: {
        ...process.env,
        ...OFFLINE,
        ...(bug === undefined
          ? {}
          : {
              BUG_FILE: join(process.cwd(), bug.file),
              BUG_FROM: String(bug.from),
              BUG_TO: String(bug.to),
              BUG_TEXT: bug.text,
            }),
      },
    },
  );
  return await child.exited;
};
/** Whether these files pass with no bug planted: a group that is red by itself catches nothing. Asked once per group. */
const clean = new Map<string, Promise<boolean>>();
const passes = async (group: readonly TestFile[]): Promise<boolean> => {
  const key = group.map(test => test.file).join('\n');
  const known = clean.get(key) ?? exitOf(group, undefined).then(code => code === 0);
  clean.set(key, known);
  return await known;
};
/** Whether these files catch the bug: red with it, green without it. A time-out (124) is a no. A red group is asked file by file. */
const catches = async (group: readonly TestFile[], bug: Bug): Promise<boolean> => {
  const code = await exitOf(group, bug);
  if (code === 0 || code === 124) return false;
  if (await passes(group)) return true;
  if (group.length === 1) return false;
  for (const test of group) if (await catches([test], bug)) return true;
  return false;
};
const size = (test: TestFile): number => [...test.runs.values()].reduce((sum, lines) => sum + lines.size, 0);
const lost: { readonly bug: Bug; readonly by: readonly string[] }[] = [];
let keptCaught = 0;
let nobody = 0;
await pool([...picked], async bug => {
  // The most specific files first, in small groups, so a catch is quick and no group runs into the time-out.
  const near = staying.filter(test => runsLine(test, bug)).sort((a, b) => size(a) - size(b));
  for (let at = 0; at < near.length; at += 12)
    if (await catches(near.slice(at, at + 12), bug)) {
      keptCaught += 1;
      return;
    }
  const by: string[] = [];
  for (const test of dropped.filter(each => runsLine(each, bug))) if (await catches([test], bug)) by.push(test.file);
  if (by.length === 0) nobody += 1;
  else lost.push({ bug, by });
});

// 4. Put back the fewest lines that catch every lost bug again.
const lineCount = new Map(tests.map(test => [test.file, test.lines]));
const back = new Set<string>();
let open = [...lost];
while (open.length > 0) {
  const votes = new Map<string, number>();
  for (const { by } of open) for (const file of by) votes.set(file, (votes.get(file) ?? 0) + 1);
  const best = [...votes].sort((a, b) => b[1] / (lineCount.get(b[0]) ?? 1) - a[1] / (lineCount.get(a[0]) ?? 1))[0]?.[0];
  if (best === undefined) break;
  back.add(best);
  open = open.filter(({ by }) => !by.includes(best));
}
const unchecked = dropped.filter(test => (checked.get(test.file) ?? 0) === 0).map(test => test.file);
const remove = dropped
  .map(test => test.file)
  .filter(file => !back.has(file) && !unchecked.includes(file))
  .sort();
const sum = (list: readonly string[]): number => list.reduce((total, file) => total + (lineCount.get(file) ?? 0), 0);
console.log(
  `PRUNE ${JSON.stringify({
    pkg,
    unitFiles: files.length,
    listed: listed.size,
    candidates: dropped.length,
    delete: remove.length,
    deleteLines: sum(remove),
    putBack: back.size,
    readByHand: read.length + unchecked.length,
    keptForALine: lineKept.length,
    bugsPossible: all.length,
    bugsPlanted: picked.size,
    caughtByStaying: keptCaught,
    caughtOnlyByCandidates: lost.length,
    caughtByNobody: nobody,
    brokenAlone: broken.length,
  })}`,
);
for (const file of remove) console.log(`DELETE\t${file}\t${checked.get(file)} bugs`);
for (const file of [...back].sort())
  console.log(
    `BACK\t${file}\t${lost
      .filter(({ by }) => by.includes(file))
      .map(({ bug }) => `${bug.file}:${bug.line} ${bug.kind}`)
      .slice(0, 3)
      .join('; ')}`,
  );
for (const file of [...read, ...unchecked].sort()) console.log(`READ\t${file}`);
for (const file of lineKept.sort()) console.log(`KEPT\t${file}\talone runs a line`);
for (const file of broken.sort())
  console.log(`BROKEN\t${file}\tfails when run alone${listed.has(file) ? ' (listed: keep it)' : ''}`);
for (const file of [...listed].filter(path => !files.includes(path)).sort()) console.log(`GONE\t${file}`);
rmSync(TMP, { recursive: true, force: true });
