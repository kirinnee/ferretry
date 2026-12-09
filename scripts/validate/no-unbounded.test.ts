import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { isUnlimitedSelect, type Rule, scanSource } from './no-unbounded.ts';

// Each gate run starts a child process and parses the whole repository: seconds on a loaded box.
setDefaultTimeout(60_000);

const root = join(import.meta.dir, '../..');
const GATE = 'scripts/validate/no-unbounded.sh';
const FILES = [GATE, 'scripts/validate/no-unbounded.ts', 'scripts/validate/no-sync-io.ts'];
const LEDGER = 'scripts/validate/unbounded-allowlist.txt';
const ALL: ReadonlySet<Rule> = new Set(['walk', 'whole-read', 'sqlite', 'json-state', 'unmarked-write']);

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { force: true, recursive: true });
});

/** A throwaway git repo holding the gate, a ledger and the planted sources; returns the gate's run. */
const run = (files: Record<string, string>, ledger = ''): { status: number | null; stderr: string; stdout: string } => {
  const dir = mkdtempSync(join(tmpdir(), 'fy-no-unbounded-'));
  scratch.push(dir);
  mkdirSync(join(dir, 'scripts/validate'), { recursive: true });
  for (const file of FILES) copyFileSync(join(root, file), join(dir, file));
  writeFileSync(join(dir, LEDGER), ledger);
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
    expect(writes(`route('POST /a', { ...imported, naturallyIdempotent: 'x' });`)).toEqual([]);
  });

  test('the key may be a const; the wrappers count at their call site; memberRoute and calls are not routes', () => {
    expect(writes(`const K = 'POST /a'; route(K, {});`)).toHaveLength(1);
    expect(writes(`taskRoute('POST /a', {}); ferretRead('DELETE /a', {});`)).toHaveLength(2);
    expect(writes(`memberRoute('POST /a', {}); call('POST /a', {}); route(key, d); route('POST /a');`)).toEqual([]);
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
