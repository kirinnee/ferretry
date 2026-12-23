import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { schemaHash } from '../../packages/core/kernel/worker-db/ops.ts';
import {
  type Computed,
  type Declared,
  type Row,
  RECORD,
  baseRecord,
  canonical,
  compute,
  coverage,
  documentHash,
  judge,
  load,
  parseRecord,
  renderRecord,
} from './store-schemas.ts';

const WHERE = 'packages/plugins/demo/contract/state.ts';
const def = (over: Record<string, unknown> = {}): Declared['def'] =>
  ({ kind: 'state', name: 'demo', path: 'demo.json', store: 'json', format: 1, ...over }) as Declared['def'];

const STATES_V1 = ['active', 'passed'] as const;
const STATES_V2 = ['active', 'passed', 'completed'] as const;
const doc = (states: readonly [string, ...string[]]) => z.object({ state: z.enum(states) }).strict();

const row = (store: Computed, covered = 'initial'): Row => ({
  id: store.id,
  kind: store.kind,
  format: store.format,
  statements: store.statements,
  hash: store.hash,
  covered,
});

const docStore = (states: readonly [string, ...string[]], over: Record<string, unknown> = {}): Computed => {
  const { stores } = compute([{ def: def({ schema: doc(states), ...over }), where: WHERE }], new Map(), schemaHash);
  return stores[0] as Computed;
};

const LIST = [
  "CREATE TABLE runs (id TEXT PRIMARY KEY, state TEXT CHECK (state IN ('active','passed')))",
  'CREATE INDEX runs_state ON runs (state)',
];
const sqliteStore = (list: readonly string[], over: Record<string, unknown> = {}, earlier?: readonly string[][]) => {
  const d = def({ path: 'demo.sqlite', store: 'sqlite', ...over });
  const served = new Map([
    [
      `${d.name}:${d.path}`,
      {
        schema: list,
        where: 'worker.ts',
        ...(earlier === undefined ? {} : { earlier: earlier.map(entry => ({ list: entry })) }),
      },
    ],
  ]);
  const { stores } = compute([{ def: d, where: WHERE }], served, schemaHash);
  return stores[0] as Computed;
};

const run = (now: Computed[], record: Row[], base?: Row[], uncovered = []) =>
  judge({ stores: now, uncovered, record, ...(base === undefined ? {} : { base }), schemaHash });
const said = (found: readonly { message: string }[]): string[] => found.map(finding => finding.message);

describe('the hash is the schema as the code defines it', () => {
  test('key order and object spelling do not move it; an enum word does', () => {
    expect(canonical({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe(canonical({ a: [2, { c: 2, d: 1 }], b: 1 }));
    expect(documentHash(doc(STATES_V1))).toBe(documentHash(doc(STATES_V1)));
    expect(documentHash(doc(STATES_V2))).not.toBe(documentHash(doc(STATES_V1)));
  });
  test('.strict() is part of what a reader accepts', () => {
    const loose = z.object({ state: z.enum(STATES_V1) });
    expect(documentHash(loose)).not.toBe(documentHash(doc(STATES_V1)));
  });
  test('a sqlite hash is the kernel schemaHash over the served list plus the step add', () => {
    const add = ['ALTER TABLE runs ADD COLUMN note TEXT'];
    const store = sqliteStore(LIST, { format: 2, upgrade: { from: 1, add } });
    expect(store.hash).toBe(schemaHash([...LIST, ...add]));
    expect(store.statements).toBe(3);
    expect(store.step).toBe('step 1');
  });
});

describe('what the code declares but the check cannot hash is said, not skipped', () => {
  test('a sqlite file no worker serves, and a json file with no schema', () => {
    const out = compute(
      [
        { def: def({ path: 'x.sqlite', store: 'sqlite' }), where: WHERE },
        { def: def({ name: 'bare' }), where: WHERE },
        { def: def({ name: 'cache', store: 'sqlite-cache', path: 'c.sqlite' }), where: WHERE },
      ],
      new Map(),
      schemaHash,
    );
    expect(out.stores).toEqual([]);
    expect(out.uncovered.map(gap => gap.id)).toEqual(['demo:x.sqlite', 'bare:demo.json']);
    expect(out.uncovered.map(gap => gap.why).join('\n')).toContain('no worker module');
  });
});

describe('rule 1: the record is the code', () => {
  test('a new store with no row names it; the same code with its row is clean', () => {
    const store = docStore(STATES_V1);
    expect(said(run([store], []).findings).join()).toContain('has no row');
    expect(run([store], [row(store)]).findings).toEqual([]);
  });
  test('a code change with the record left behind names the store and both hashes', () => {
    const before = docStore(STATES_V1);
    const after = docStore(STATES_V2);
    const [finding] = said(run([after], [row(before)]).findings);
    expect(finding).toContain('demo:demo.json');
    expect(finding).toContain(before.hash.slice(0, 12));
    expect(finding).toContain(after.hash.slice(0, 12));
    expect(finding).toContain('docs/upgrade-step.md');
  });
  test('a row nothing declares any more is called out', () => {
    const store = docStore(STATES_V1);
    const ghost: Row = { ...row(store), id: 'gone:gone.json' };
    expect(said(run([store], [row(store), ghost]).findings).join()).toContain('gone:gone.json is recorded');
  });
});

describe('rule 2 (red first): a changed schema needs its step, judged against the base record', () => {
  const v1 = docStore(STATES_V1);
  const base = [row(v1)];

  test('one enum list edited, record updated by hand, no format bump: REFUSED', () => {
    const v2 = docStore(STATES_V2);
    const found = run([v2], [row(v2)], base);
    expect(found.refusals).toHaveLength(1);
    expect(said(found.refusals)[0]).toContain('the format did not move');
    expect(said(found.refusals)[0]).toContain(v1.hash.slice(0, 12));
    expect(said(found.refusals)[0]).toContain('docs/upgrade-step.md');
  });
  test('format bumped but the def has no upgrade: REFUSED', () => {
    const v2 = docStore(STATES_V2, { format: 2 });
    expect(said(run([v2], [row(v2)], base).refusals)[0]).toContain('no `upgrade`');
  });
  test('format bumped with its step and the record updated: PASSES, and the row says how', () => {
    const v2 = docStore(STATES_V2, { format: 2, upgrade: { from: 1, run: (old: unknown) => old } });
    const found = run([v2], [row(v2, 'step 1→2')], base);
    expect(found.findings).toEqual([]);
    expect(found.rows[0]?.covered).toBe('step 1→2');
  });
  test('upgrade { none } is a step the review reads', () => {
    const v2 = docStore(STATES_V2, { format: 2, upgrade: { none: 'evidence is never rewritten' } });
    expect(run([v2], [row(v2, 'none')], base).findings).toEqual([]);
  });
  test('the step is there but the record was not updated: still red (rule 1)', () => {
    const v2 = docStore(STATES_V2, { format: 2, upgrade: { from: 1, run: (old: unknown) => old } });
    expect(run([v2], base, base).findings).toHaveLength(1);
  });
  test('a hand-edited row that claims a cover the change does not have is red', () => {
    const v2 = docStore(STATES_V2);
    expect(run([v2], [row(v2, 'step 1→2')], base).refusals).toHaveLength(1);
  });
  test('a row dropped from the record while the store is still declared is red', () => {
    expect(said(run([v1], [], base).findings).join()).toContain('its row was removed');
  });
  test('no base record (the change that introduces the file) compares nothing', () => {
    expect(run([docStore(STATES_V2)], [row(docStore(STATES_V2))]).findings).toEqual([]);
  });
});

describe('sqlite: append is the kernel tail, an edit is not', () => {
  const v1 = sqliteStore(LIST);
  const base = [row(v1)];

  test('an appended CREATE is covered as tail', () => {
    const appended = sqliteStore([...LIST, 'CREATE TABLE notes (id TEXT PRIMARY KEY)']);
    const found = run([appended], [row(appended, 'tail')], base);
    expect(found.findings).toEqual([]);
    expect(found.rows[0]?.covered).toBe('tail');
  });
  test('an edited CHECK (the loops case: a word added to a contract list) is REFUSED', () => {
    const edited = sqliteStore([LIST[0]?.replace("'passed'", "'passed','completed'") as string, LIST[1] as string]);
    const found = run([edited], [row(edited)], base);
    expect(said(found.refusals)[0]).toContain('Append the new statement to the END');
    expect(said(found.refusals)[0]).toContain(v1.hash.slice(0, 12));
  });
  test('a removed or reordered statement is REFUSED', () => {
    expect(
      run([sqliteStore([LIST[0] as string])], [row(sqliteStore([LIST[0] as string]))], base).refusals,
    ).toHaveLength(1);
    expect(
      run([sqliteStore([...LIST].reverse())], [row(sqliteStore([...LIST].reverse()))], base).refusals,
    ).toHaveLength(1);
  });
  test('an edit whose old list the worker registers as `earlier` is covered', () => {
    const edited = sqliteStore(
      [LIST[0]?.replace("'passed'", "'passed','completed'") as string, LIST[1] as string],
      {},
      [[...LIST]],
    );
    const found = run([edited], [row(edited, 'earlier')], base);
    expect(found.findings).toEqual([]);
  });
  test('an edit with the format bumped and an `add` step is covered', () => {
    const add = ['ALTER TABLE runs ADD COLUMN note TEXT'];
    const bumped = sqliteStore(LIST, { format: 2, upgrade: { from: 1, add } });
    expect(run([bumped], [row(bumped, 'step 1→2')], base).findings).toEqual([]);
  });
  test('a file with no format (tail host) is covered by append alone', () => {
    const zero = (list: readonly string[]): Computed => ({
      ...v1,
      format: 0,
      list,
      statements: list.length,
      hash: schemaHash(list),
    });
    const old = zero(LIST);
    expect(coverage(row(old), zero([...LIST, 'CREATE TABLE n (a)']), schemaHash)).toEqual({ covered: 'tail' });
    const refused = coverage(row(old), zero([LIST[1] as string]), schemaHash);
    expect('refusal' in refused && refused.refusal).toContain('no `format` to bump');
  });
});

describe('the record file', () => {
  test('renders and parses back', () => {
    const rows = [row(docStore(STATES_V1)), row(sqliteStore(LIST), 'tail')];
    expect(parseRecord(renderRecord(rows))).toEqual([...rows].sort((a, b) => a.id.localeCompare(b.id)));
  });
  test('a malformed row is refused by sentence', () => {
    expect(() => parseRecord('a\tb\n')).toThrow('tab-separated columns');
  });
  test('the committed record parses, with unique ids and a 64-hex hash each', () => {
    const rows = parseRecord(readFileSync(join(import.meta.dir, '..', '..', RECORD), 'utf8'));
    expect(rows.length).toBeGreaterThan(100);
    expect(new Set(rows.map(item => item.id)).size).toBe(rows.length);
    for (const item of rows) expect(item.hash).toMatch(/^[0-9a-f]{64}$/u);
  });
});

describe('format moves one step at a time', () => {
  test('1 → 3 with a step from 2 leaves a file at 1 too_old: REFUSED; `none` may jump', () => {
    const v1 = docStore(STATES_V1);
    const jump = docStore(STATES_V2, { format: 3, upgrade: { from: 2, run: (old: unknown) => old } });
    expect(said(run([jump], [row(jump)], [row(v1)]).refusals)[0]).toContain('too_old');
    const none = docStore(STATES_V2, { format: 3, upgrade: { none: 'dropped on purpose' } });
    expect(run([none], [row(none, 'none')], [row(v1)]).refusals).toEqual([]);
  });
});

describe('the base record is read from the base, even in a clone that has no merge-base with it', () => {
  const git = (cwd: string, ...args: string[]): void => void execFileSync('git', args, { cwd, stdio: 'ignore' });
  const repo = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'store-schemas-'));
    git(dir, 'init', '-q', '-b', 'main');
    git(dir, 'config', 'user.email', 't@example.invalid');
    git(dir, 'config', 'user.name', 't');
    writeFileSync(join(dir, 'a.txt'), 'a');
    git(dir, 'add', '.');
    git(dir, 'commit', '-qm', 'a');
    return dir;
  };
  test('an unrelated base commit (what a depth-1 fetch gives CI) is read by its tip', () => {
    const dir = repo();
    try {
      const rows = [row(docStore(STATES_V1))];
      git(dir, 'checkout', '-q', '--orphan', 'base');
      mkdirSync(join(dir, 'config'));
      writeFileSync(join(dir, RECORD), renderRecord(rows));
      git(dir, 'add', RECORD);
      git(dir, 'commit', '-qm', 'base');
      git(dir, 'checkout', '-q', 'main');
      expect(baseRecord(dir, 'base').rows).toEqual(rows);
      expect(baseRecord(dir, 'main')).toEqual({}); // a base with no record yet: the change that introduces it
      expect(baseRecord(dir, 'origin/nowhere')).toEqual({ unreadable: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the real tree', () => {
  test('every sqlite file (declared or the Tail host’s) is hashed, and no worker module goes unread', async () => {
    const loaded = await load(join(import.meta.dir, '..', '..'));
    const sqlite = loaded.stores.filter(store => store.kind === 'sqlite').map(store => store.id);
    for (const id of [
      'asks:asks.sqlite',
      'board:board.sqlite',
      'lineage:lineage.sqlite',
      'loops:loops.sqlite',
      'receipts:receipts.db',
      'reservations:reservations.sqlite',
      'tail-log:tails.sqlite',
      'launch-ledger:launches.sqlite',
    ])
      expect(sqlite).toContain(id);
    expect(loaded.uncovered.filter(gap => gap.why.includes('worker module could not be read'))).toEqual([]);
    expect(loaded.uncovered.filter(gap => gap.why.includes('no worker module'))).toEqual([]);
  });
});
