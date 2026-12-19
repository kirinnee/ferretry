import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { isUnlimitedSelect, makeKeyResolver, type Rule, scanSource } from './no-unbounded.ts';

// Each gate run starts a child process and parses the whole repository: seconds on a loaded box.
setDefaultTimeout(60_000);

const root = join(import.meta.dir, '../..');
const GATE = 'scripts/validate/no-unbounded.sh';
const FILES = [GATE, 'scripts/validate/no-unbounded.ts', 'scripts/validate/no-sync-io.ts'];
// One ledger per package, in the package's own folder: the fixture plugin's is this one.
const LEDGER = 'packages/plugins/fixture/unbounded-ledger.txt';
const ALL: ReadonlySet<Rule> = new Set(['walk', 'whole-read', 'sqlite', 'json-state', 'unmarked-write']);

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { force: true, recursive: true });
});

/** A throwaway git repo holding the gate, a ledger and the planted sources; returns the gate's run. */
const run = (
  files: Record<string, string>,
  ledger = '',
  otherLedgers: Record<string, string> = {},
): { status: number | null; stderr: string; stdout: string } => {
  const dir = mkdtempSync(join(tmpdir(), 'fy-no-unbounded-'));
  scratch.push(dir);
  mkdirSync(join(dir, 'scripts/validate'), { recursive: true });
  for (const file of FILES) copyFileSync(join(root, file), join(dir, file));
  for (const [path, text] of Object.entries({ [LEDGER]: ledger, ...otherLedgers })) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'));
  spawnSync('git', ['init', '-q'], { cwd: dir });
  spawnSync('git', ['add', '-A'], { cwd: dir });
  return spawnSync('bash', [join(dir, GATE)], {
    cwd: dir,
    encoding: 'utf8',
  });
};

const PLUGIN = 'packages/plugins/fixture/daemon/lib/scan.ts';
const WALK = `import { readdir } from 'node:fs/promises';\nexport const all = async (dir: string) => await readdir(dir);\n`;

describe('the unbounded-read gate', () => {
  test('is clean on this repository', () => {
    const result = spawnSync('bash', [join(root, GATE)], { cwd: root, encoding: 'utf8' });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  test('a line in the wrong package ledger is refused, with the sentence saying where it goes', () => {
    const line = `1 ${PLUGIN}::walk  # today: fixture\n`;
    const result = run({ [PLUGIN]: WALK }, '', { 'packages/plugins/other/unbounded-ledger.txt': line });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('packages/plugins/other/unbounded-ledger.txt');
    expect(result.stderr).toContain(`${PLUGIN}::walk belongs in ${LEDGER}`);
  });

  test('a line for a path no package owns is refused wherever it is filed', () => {
    const result = run({}, '', { 'packages/plugins/other/unbounded-ledger.txt': '1 scripts/x.ts::walk  # today: x\n' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('scripts/x.ts::walk belongs to no package');
  });

  test('each package ledger counts for its own files, and the right file passes', () => {
    const other = 'packages/plugins/other/daemon/lib/scan.ts';
    const result = run({ [PLUGIN]: WALK, [other]: WALK }, `1 ${PLUGIN}::walk  # today: fixture\n`, {
      'packages/plugins/other/unbounded-ledger.txt': `1 ${other}::walk  # today: other\n`,
    });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  test('a planted readdir walk in a fixture plugin fails', () => {
    const result = run({ [PLUGIN]: WALK });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${PLUGIN}::walk: 1 found, the ledger allows 0`);
  });

  test('the same walk passes once the ledger declares it, exactly', () => {
    expect(run({ [PLUGIN]: WALK }, `1 ${PLUGIN}::walk  # today: fixture\n`).status).toBe(0);
  });

  test('a ledger line that is too high fails until it is lowered', () => {
    const result = run({ [PLUGIN]: WALK }, `2 ${PLUGIN}::walk  # today: fixture\n`);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('lower it');
  });

  test('a test file and a file outside the daemon halves are not counted for walk', () => {
    const result = run({
      'packages/plugins/fixture/tests/unit/scan.test.ts': WALK,
      'packages/plugins/fixture/cli/scan.ts': WALK,
    });
    expect(result.status).toBe(0);
  });

  test('a whole-file read, a SELECT with no LIMIT and a json def with no maxBytes each fail', () => {
    const result = run({
      'packages/plugins/fixture/daemon/lib/read.ts': `import { readFile } from 'node:fs/promises';\nexport const t = (p: string) => readFile(p, 'utf8');\n`,
      'packages/plugins/fixture/daemon/lib/rows.ts':
        'export const rows = (db: { query(s: string): unknown }) => db.query(`SELECT id FROM cards`);\n',
      'packages/plugins/fixture/contract/state.ts': `export const Cards = defineState({ name: 'cards', path: 'cards.json', store: 'json', format: 1 });\n`,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('read.ts::whole-read');
    expect(result.stderr).toContain('rows.ts::sqlite');
    expect(result.stderr).toContain('state.ts::json-state');
  });

  test('binding a counted function to another name is refused', () => {
    const result = run({
      [PLUGIN]: `import { readdir as ls } from 'node:fs/promises';\nexport const all = async (d: string) => await ls(d);\n`,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('bound to another name');
  });

  test('binding a counted function by assignment is refused too', () => {
    for (const bind of ['const ls = readdir;', 'const read = fs.readFile;']) {
      const scan = scanSource('fixture.ts', bind, ALL);
      expect(scan.aliases).toHaveLength(1);
    }
    expect(scanSource('fixture.ts', 'const all = await readdir(d);', ALL).aliases).toEqual([]);
  });

  test('a file that will not parse breaks the gate instead of passing it', () => {
    expect(run({ [PLUGIN]: 'export const = ;\n' }).status).toBe(2);
  });
});

const MANIFEST = 'packages/plugins/fixture/manifest.ts';
const ROUTE_HEAD = `import { route } from '@ferretry/kernel/manifest';\nconst base = { minimum: 'operator', caller: 'person', audit: { skip: 'x' }, guard: { none: 'x' } } as const;\n`;
const manifest = (body: string): Record<string, string> => ({ [MANIFEST]: `${ROUTE_HEAD}${body}\n` });

describe('the unmarked-write rule', () => {
  test('a planted POST route with no mark fails', () => {
    const result = run(manifest(`export const a = route('POST /v1/fixture', { ...base });`));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${MANIFEST}::unmarked-write: 1 found, the ledger allows 0`);
  });

  test('naturallyIdempotent, or idempotent, makes it pass', () => {
    expect(
      run(manifest(`export const a = route('POST /v1/fixture', { ...base, naturallyIdempotent: 'sets a flag' });`))
        .status,
    ).toBe(0);
    expect(
      run(
        manifest(
          `export const a = route('DELETE /v1/fixture/:id', { ...base, idempotent: { reconcile: 'GET /v1/fixture/:id' } });`,
        ),
      ).status,
    ).toBe(0);
  });

  test('a route that names both marks is refused outright, whatever the ledger says', () => {
    const body = `export const a = route('PUT /v1/fixture', { ...base, naturallyIdempotent: 'x', idempotent: { reconcile: 'GET /v1/fixture' } });`;
    const result = run(manifest(body), `1 ${MANIFEST}::unmarked-write  # today: fixture\n`);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('both');
    expect(run(manifest(body)).status).toBe(1);
  });

  test('the ledger is exact both ways', () => {
    const body = `export const a = route('PATCH /v1/fixture', { ...base });`;
    expect(run(manifest(body), `1 ${MANIFEST}::unmarked-write  # today: fixture\n`).status).toBe(0);
    const high = run(manifest(body), `2 ${MANIFEST}::unmarked-write  # today: fixture\n`);
    expect(high.status).toBe(1);
    expect(high.stderr).toContain('lower it');
    const gone = run(
      manifest(`export const a = route('GET /v1/fixture', { ...base });`),
      `1 ${MANIFEST}::unmarked-write  # today: fixture\n`,
    );
    expect(gone.status).toBe(1);
    expect(gone.stderr).toContain('0 left');
  });
});

describe('the unmarked-write rule across files', () => {
  test('a write key imported from another file fails; the same key marked passes; ledger is exact', () => {
    const contract = `export const CALL = 'POST /v1/fixture/call';\nexport const READ = 'GET /v1/fixture';\n`;
    const index = `export * from './apps.ts';\n`;
    const files = (body: string): Record<string, string> => ({
      'packages/plugins/fixture/contract/apps.ts': contract,
      'packages/plugins/fixture/contract/index.ts': index,
      [MANIFEST]: `import { route } from '@ferretry/kernel/manifest';\nimport { CALL, READ } from './contract/index.ts';\n${body}\n`,
    });
    const result = run(files(`export const a = route(CALL, {});\nexport const b = route(READ, {});`));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${MANIFEST}::unmarked-write: 1 found, the ledger allows 0`);
    expect(
      run(files(`export const a = route(CALL, { naturallyIdempotent: 'x' });\nexport const b = route(READ, {});`))
        .status,
    ).toBe(0);
    expect(
      run(files(`export const a = route(CALL, {});`), `1 ${MANIFEST}::unmarked-write  # today: fixture\n`).status,
    ).toBe(0);
  });

  test('a route call bound to another name fails the gate', () => {
    const result = run(manifest(`const r = route;\nexport const a = r('POST /v1/fixture', { ...base });`));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('bound to another name');
  });
});

describe('what the counter reads', () => {
  const writes = (code: string): readonly string[] =>
    scanSource('fixture.ts', code, ALL)
      .hits.filter(found => found.rule === 'unmarked-write')
      .map(found => found.rule);

  test('a GET or HEAD route needs no mark; every other method does', () => {
    expect(writes(`route('GET /a', {}); route('HEAD /a', {});`)).toEqual([]);
    expect(
      writes(`route('POST /a', {}); route('PUT /a', {}); route('PATCH /a', {}); route('DELETE /a', {});`),
    ).toHaveLength(4);
  });

  test('the descriptor is followed through a const, as const and a spread', () => {
    expect(
      writes(
        `const D = { naturallyIdempotent: 'x' } as const; route('POST /a', D); route('POST /b', { ...D, noStore: true });`,
      ),
    ).toEqual([]);
    expect(writes(`const D = { noStore: true }; route('POST /a', D); route('POST /b', { ...D });`)).toHaveLength(2);
  });

  test('a descriptor that cannot be followed counts as unmarked (fails closed)', () => {
    expect(writes(`route('POST /a', imported); route('POST /b', { ...imported });`)).toHaveLength(2);
  });

  test('the key may be a const; the wrappers count at their call site; memberRoute and calls are not routes', () => {
    expect(writes(`const K = 'POST /a'; route(K, {});`)).toHaveLength(1);
    expect(writes(`taskRoute('POST /a', {}); ferretRead('DELETE /a', {});`)).toHaveLength(2);
    expect(writes(`memberRoute('POST /a', {}); call('POST /a', {}); route('POST /a');`)).toEqual([]);
  });

  test('a key it cannot read is judged a write (fails closed): a bare identifier, a helper, a factory', () => {
    expect(writes(`route(key, d);`)).toHaveLength(1);
    expect(writes(`const w = (k, d) => route(k, d); w('POST /x', {});`)).toHaveLength(1);
    expect(writes(`function make(k) { return route(k, { ...base }); }`)).toHaveLength(1);
    expect(writes(`['a'].map(n => route('POST /v1/' + n, {}));`)).toHaveLength(1);
  });

  test('a wrapper named like a route call is judged at its call sites, not at its own route(key, d)', () => {
    expect(
      writes(`const taskRoute = (key, d) => [route(key, d), route(formerPath(key), d)]; taskRoute('POST /a', {});`),
    ).toHaveLength(1);
    expect(writes(`function ferretRead(key, d = {}) { return route(key, d); } ferretRead('GET /a', {});`)).toEqual([]);
    expect(writes(`const taskRoute = (key, d) => route('POST /fixed/' + key, d);`)).toHaveLength(1);
  });

  test('a template or concatenation whose head says GET/HEAD is a read; any other head is a write', () => {
    expect(writes("route(`GET /v1/${id}`, {}); route('HEAD /v1/' + id, {});")).toEqual([]);
    expect(writes('route(`POST /v1/${id}`, {});')).toHaveLength(1);
    expect(writes("route(`${method} /v1/x`, {}); route('POST ' + path, {});")).toHaveLength(2);
  });

  test('a member route call: a namespace import counts, a key-shaped string counts, an unrelated .route does not', () => {
    expect(writes(`import * as m from 'x'; m.route('POST /a', {}); m.taskRoute('PUT /b', {});`)).toHaveLength(2);
    expect(writes(`kernel.route('POST /a', {}); x.route(\`\${r.method} \${r.path}\`, call);`)).toHaveLength(1);
    expect(writes(`context.route('**/x', handler); page.route(url, handler);`)).toEqual([]);
  });

  test('a route call bound to another name is refused, as a counted function is', () => {
    for (const bind of [
      `import { route as r } from 'k';`,
      `const r = route;`,
      `const r = k.taskRoute;`,
      `const { ferretRead: fr } = k;`,
      `import { memberRoute as mr } from 'k';`,
    ]) {
      expect(scanSource('fixture.ts', bind, ALL).aliases).toHaveLength(1);
    }
    expect(scanSource('fixture.ts', `import { route } from 'k'; const { taskRoute } = k;`, ALL).aliases).toEqual([]);
  });

  test('a spread that cannot be read beside an explicit mark may carry the other one: refused as both', () => {
    const scan = scanSource('fixture.ts', `route('POST /a', { ...imported, naturallyIdempotent: 'x' });`, ALL);
    expect(scan.bothMarks).toHaveLength(1);
    expect(scan.hits).toEqual([]);
    expect(writes(`route('POST /a', { ...imported, noStore: true });`)).toHaveLength(1);
  });

  test('both marks are reported apart from the count', () => {
    const scan = scanSource(
      'fixture.ts',
      `route('POST /a', { idempotent: { reconcile: 'GET /a' }, naturallyIdempotent: 'x' });`,
      ALL,
    );
    expect(scan.bothMarks).toHaveLength(1);
    expect(scan.hits).toEqual([]);
  });

  test('an imported key is read through a relative import, export { K } from and export * from', () => {
    const files: Record<string, string> = {
      'p/contract/apps.ts': `export const CALL = 'POST /v1/a/call' as const;\nexport const GET_ONE = 'GET /v1/a';\nconst L = 'PUT /v1/l';\nexport { L as LOCAL };\n`,
      'p/contract/mid.ts': `export { CALL as RENAMED } from './apps.ts';\n`,
      'p/contract/index.ts': `export * from './apps.ts';\nexport * from './mid';\n`,
      'p/other.ts': `export const OTHER = 'DELETE /v1/o';\n`,
    };
    const resolve = makeKeyResolver(path => files[path]);
    const scan = (code: string) =>
      scanSource('p/manifest.ts', code, ALL, resolve).hits.filter(found => found.rule === 'unmarked-write');
    const head = (names: string, from: string): string => `import { ${names} } from '${from}';\n`;
    expect(scan(head('CALL', './contract/index.ts') + 'route(CALL, {});')).toHaveLength(1);
    expect(scan(head('GET_ONE', './contract/index.ts') + 'route(GET_ONE, {});')).toEqual([]);
    expect(scan(head('RENAMED', './contract/index.ts') + 'route(RENAMED, {});')).toHaveLength(1);
    expect(scan(head('LOCAL', './contract/apps.ts') + 'route(LOCAL, {});')).toHaveLength(1);
    expect(scan(head('OTHER', './other') + 'route(OTHER, {});')).toHaveLength(1);
    expect(scan(head('CALL', './contract/index.ts') + 'route(CALL, { naturallyIdempotent: "x" });')).toEqual([]);
    // Unresolved (a package import, a missing name, no resolver) is still a write.
    expect(scan(head('CALL', '@pkg/contract') + 'route(CALL, {});')).toHaveLength(1);
    expect(scan(head('MISSING', './contract/index.ts') + 'route(MISSING, {});')).toHaveLength(1);
    expect(
      scanSource('p/manifest.ts', head('GET_ONE', './contract/apps.ts') + 'route(GET_ONE, {});', ALL).hits,
    ).toHaveLength(1);
  });

  test('an export chain deeper than the hop limit is not followed (counted as a write)', () => {
    const files: Record<string, string> = { 'a0.ts': `export const K = 'GET /x';\n` };
    for (let hop = 1; hop <= 6; hop += 1)
      files[`a${String(hop)}.ts`] = `export { K } from './a${String(hop - 1)}.ts';\n`;
    const resolve = makeKeyResolver(path => files[path]);
    const at = (hop: number) =>
      scanSource('m.ts', `import { K } from './a${String(hop)}.ts'; route(K, {});`, ALL, resolve).hits;
    expect(at(2)).toEqual([]);
    expect(at(6)).toHaveLength(1);
  });

  test('a rule outside the scope counts nothing', () => {
    expect(scanSource('fixture.ts', `route('POST /a', {});`, new Set<Rule>(['walk'])).hits).toEqual([]);
  });

  const hits = (code: string, rules: ReadonlySet<Rule> = ALL): readonly string[] =>
    scanSource('fixture.ts', code, rules).hits.map(found => found.rule);

  test('walks: fs, Glob and a store collection', () => {
    expect(
      hits(
        `await fs.readdir(d); readdirSync(d); opendir(d); new Glob('*'); await state.list(F); await kernel.state.list(F);`,
      ),
    ).toEqual(['walk', 'walk', 'walk', 'walk', 'walk', 'walk']);
  });

  test('reads: readFile, state.records and Bun.file bodies; a bounded tail is not one', () => {
    expect(hits(`readFile(p); await state.records(F); await Bun.file(p).text(); await Bun.file(p).json();`)).toEqual([
      'whole-read',
      'whole-read',
      'whole-read',
      'whole-read',
    ]);
    expect(
      hits(`await state.tail(F, { maxBytes: 1 }); await Bun.file(p).slice(0, 10).text(); await state.read(F);`),
    ).toEqual([]);
  });

  test('kernel state: entries is a walk, lines a whole-read', () => {
    expect(
      hits(`await state.entries(F, n); for await (const l of state.lines(F)) {} kernel.state.entries(F, n);`),
    ).toEqual(['walk', 'whole-read', 'walk']);
  });

  test('a name bound to Bun.file counts its whole-body reads; a slice of one does not', () => {
    expect(
      hits(
        `async function f() { const file = Bun.file(p); if (!(await file.exists())) return; await file.json(); await file.bytes(); }`,
      ),
    ).toEqual(['whole-read', 'whole-read']);
    expect(hits(`const handle = Bun.file(p); await handle.slice(0, 10).text(); await other.text();`)).toEqual([]);
    expect(hits(`const file = somethingElse(p); await file.json();`)).toEqual([]);
  });

  test('a rule outside the file scope is not counted', () => {
    expect(hits(`readdir(d); defineState({ store: 'json' });`, new Set<Rule>(['json-state']))).toEqual(['json-state']);
  });

  test('json state: a maxBytes, or another store, is fine', () => {
    expect(hits(`defineState({ name: 'a', path: 'a.json', store: 'json', maxBytes: 1024 });`)).toEqual([]);
    expect(hits(`defineState({ name: 'a', path: 'a.db', store: 'sqlite' });`)).toEqual([]);
  });

  test('sqlite: a LIMIT, a lone aggregate, a PRAGMA and a straight .get() are one page or one row', () => {
    expect(hits('db.query("SELECT id FROM t WHERE x = ? LIMIT 50").all(1);')).toEqual([]);
    expect(hits('db.query("SELECT count(*) AS n FROM t").get();')).toEqual([]);
    expect(hits('db.query("PRAGMA user_version");')).toEqual([]);
    expect(hits('db.query("SELECT id FROM t WHERE k = ?").get(1);')).toEqual([]);
    expect(hits('db.query("SELECT id FROM t WHERE x = ?").all(1);')).toEqual(['sqlite']);
    expect(hits('db.prepare(`WITH r AS (SELECT 1) SELECT * FROM r`);')).toEqual(['sqlite']);
    expect(hits('db.query("SELECT kind, count(*) FROM t GROUP BY kind").all();')).toEqual(['sqlite']);
  });

  test('isUnlimitedSelect ignores comments around a LIMIT', () => {
    expect(isUnlimitedSelect('-- page\nSELECT id FROM t /* all */')).toBe(true);
    expect(isUnlimitedSelect('SELECT id FROM t LIMIT 1')).toBe(false);
    expect(isUnlimitedSelect('INSERT INTO t VALUES (1)')).toBe(false);
  });
});
