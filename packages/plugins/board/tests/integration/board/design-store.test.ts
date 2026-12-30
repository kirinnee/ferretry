/** The designs on a real database thread and real files: what is written is read again by a daemon that starts anew, and every guard holds. */
import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NEWER_FILE_WORDS, type StateFileDef } from '@ferretry/kernel/contract';
import { bunWorkers, state, workersFor } from '@ferretry/kernel/host';
import { BoardDbFile } from '../../../contract/board-db.ts';
import { DesignPartsState, DesignsDbFile } from '../../../contract/designs-db.ts';
import type { DesignComment, TaskId } from '../../../contract/index.ts';
import { SqliteDesignStore } from '../../../daemon/adapters/store/design-store.ts';
import { DESIGNS_DB_SCHEMA } from '../../../daemon/adapters/store/designs-db-schema.ts';
import { type LazyBoardDb, lazyBoardDb } from '../../../daemon/adapters/store/lazy-db.ts';
import { DESIGNS_DB_WORKER_URL } from '../../../daemon/design-wiring.ts';
import { KeyedSerial } from '../../../daemon/lib/projects/index.ts';
import type { DesignRecord } from '../../../daemon/lib/work/design-ports.ts';
import { shaOf } from '../../support/design-world.ts';
import { type ThreadTime, threadTime } from '../../support/thread-time.ts';

const C1 = 'C1' as TaskId;
const C2 = 'C2' as TaskId;
const AT = '2026-12-28T10:00:00.000Z';
const LATER = '2026-12-28T11:00:00.000Z';
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

const open: LazyBoardDb[] = [];
const homes: string[] = [];
const times: ThreadTime[] = [];
afterEach(async () => {
  for (const db of open.splice(0)) await db.close();
  for (const time of times.splice(0)) time.end();
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

const rig = async (existing?: string) => {
  const home = existing ?? (await mkdtemp(join(tmpdir(), 'fy-designs-')));
  if (existing === undefined) homes.push(home);
  const port = state.createStatePort({
    home,
    pluginId: 'board',
    fs: state.createNodeHostFs(),
    files: [BoardDbFile, DesignsDbFile, DesignPartsState] as unknown as StateFileDef[],
  });
  // No row here is about time: the store's own waits stand still while the thread works, so a disk that is busy for long refuses nothing.
  const time = threadTime();
  times.push(time);
  const db = lazyBoardDb({
    workers: time.over(workersFor(bunWorkers(), () => (def, name) => port.sqliteGrant(def, name))),
    clock: time.clock,
    file: { url: DESIGNS_DB_WORKER_URL, def: DesignsDbFile },
  });
  open.push(db);
  let minted = 0;
  const run = crypto.randomUUID();
  const store = new SqliteDesignStore({
    db,
    state: port,
    serial: new KeyedSerial(),
    mint: () => {
      minted += 1;
      return `${run}-${String(minted)}`;
    },
  });
  return { home, db, store, folder: join(home, 'state', 'board', 'designs') };
};
type Rig = Awaited<ReturnType<typeof rig>>;

const send = async ({ store }: Rig, task: TaskId, text: string, at = AT): Promise<string> => {
  const sha = shaOf(text);
  await store.keep(task, { sha, bytes: bytes(text).byteLength, kind: 'page' }, bytes(text), at);
  return sha;
};
const record = (version: number, texts: readonly string[], over: Partial<DesignRecord> = {}): DesignRecord => ({
  version,
  state: 'waits',
  approver: 'owner',
  at: AT,
  body: {
    content: {
      pages: texts.map((text, at) => ({
        id: `p${String(at)}`,
        title: 'P',
        sha: shaOf(text),
        bytes: bytes(text).byteLength,
      })),
      pictures: [],
    },
    reasons: [{ code: 'owner-idea', text: 'the owner’s own idea' }],
    decisions: [{ page: 'p0', words: 'a second tank' }],
  },
  ...over,
});
const request = (id: string) => ({ caller: 'ferret:lead', id, asked: { id } });
/**
 * Why something was refused: the sentence, and the cause behind it. Never `expect(…).rejects` here: while Bun waits inside that it may hear no
 * answer of the database's thread, and what comes is the end of the wait, which reads like any other refusal.
 */
const refusal = async (asked: Promise<unknown>): Promise<string> =>
  await asked.then(
    () => 'not refused',
    (error: Error & { detail?: string }) => `${error.message}: ${error.detail ?? ''}`,
  );

test('a damaged file is the designs’ alone: the Board does not stop for it', () => {
  for (const file of [DesignsDbFile, DesignPartsState]) expect(file.onDamaged).toHaveProperty('narrower');
  expect(BoardDbFile.onDamaged).toBe('subsystem');
});

test('a damaged file, or one of a newer Ferretry, says so and is left as it is', async () => {
  const world = await rig();
  await send(world, C1, 'one');
  await world.store.add(C1, record(1, ['one']), [], request('r1'));
  await open.pop()?.close();
  const file = join(world.home, 'state', 'board', 'designs.sqlite');
  const said = async (): Promise<string> => {
    const again = await rig(world.home);
    const words = await again.store.rows(C1).then(
      () => 'read',
      (error: unknown) => (error as Error).message,
    );
    await open.pop()?.close();
    return words;
  };
  const newer = new Database(file);
  newer.run("UPDATE meta SET value = 'of a newer one' WHERE key = 'schema_hash'");
  newer.close();
  expect(await said()).toBe(NEWER_FILE_WORDS);
  await writeFile(file, 'no database');
  expect(await said()).toBe('the design cannot be read on this computer right now');
  expect(await readFile(file, 'utf8')).toBe('no database');
});

describe('versions', () => {
  test('are written whole, listed newest first, and are there after a restart', async () => {
    const first = await rig();
    await send(first, C1, 'one');
    await send(first, C1, 'two');
    expect(await first.store.add(C1, record(1, ['one']), [], request('r1'))).toBe(1);
    await first.store.add(C1, record(2, ['one', 'two']), [{ version: 1, from: 'waits', to: 'older' }], request('r2'));
    await open.pop()?.close();
    const again = await rig(first.home);
    expect(await again.store.rows(C1)).toEqual([
      { version: 2, state: 'waits', approver: 'owner', at: AT },
      { version: 1, state: 'older', approver: 'owner', at: AT },
    ]);
    expect(await again.store.record(C1, 2)).toEqual(record(2, ['one', 'two']));
    expect(await again.store.record(C1, 9)).toBeUndefined();
    expect(await again.store.rows(C2)).toEqual([]);
    expect(new TextDecoder().decode((await again.store.part(C1, shaOf('two')))?.bytes)).toBe('two');
  });
  test('one request makes one version, and says which', async () => {
    const world = await rig();
    await send(world, C1, 'one');
    await world.store.add(C1, record(1, ['one']), [], request('r1'));
    expect(await world.store.madeBy(request('r1'))).toBe(1);
    expect(await world.store.madeBy(request('r2'))).toBeUndefined();
    expect(await world.store.add(C1, record(2, ['one']), [], request('r1'))).toBe(1);
    expect(await world.store.rows(C1)).toHaveLength(1);
  });
  test('a version that names a part which is gone is not written, nor what it would replace', async () => {
    const world = await rig();
    await send(world, C1, 'one');
    await world.store.add(C1, record(1, ['one']), [], request('r1'));
    const second = world.store.add(
      C1,
      record(2, ['one', 'gone']),
      [{ version: 1, from: 'waits', to: 'older' }],
      request('r2'),
    );
    expect(await refusal(second)).toContain('nothing was written');
    expect((await world.store.rows(C1)).map(row => [row.version, row.state])).toEqual([[1, 'waits']]);
  });
  test('more parts than one statement names', async () => {
    const world = await rig();
    const texts = Array.from({ length: 100 }, (_, at) => `page ${String(at)}`);
    for (const text of texts) await send(world, C1, text);
    const pictures = Array.from({ length: 30 }, (_, at) => `picture ${String(at)}`);
    for (const text of pictures)
      await world.store.keep(
        C1,
        { sha: shaOf(text), bytes: text.length, kind: 'picture', type: 'png' },
        bytes(text),
        AT,
      );
    const large = record(1, texts);
    const body = {
      ...large.body,
      content: {
        ...large.body.content,
        pictures: pictures.map(text => ({
          path: `${text}.png`,
          sha: shaOf(text),
          bytes: text.length,
          type: 'png' as const,
        })),
      },
    };
    await world.store.add(C1, { ...large, body }, [], request('r1'));
    expect((await world.store.held(C1, [...texts, ...pictures].map(shaOf))).length).toBe(130);
    expect((await world.store.part(C1, shaOf('picture 29')))?.part.type).toBe('png');
  });
});

describe('a change of state', () => {
  test('is made once, with the words, and only from the state it names', async () => {
    const world = await rig();
    await send(world, C1, 'one');
    await world.store.add(C1, record(1, ['one']), [], request('r1'));
    expect(
      await world.store.change(C1, [{ version: 1, from: 'waits', to: 'changes', words: 'less "water"' }], LATER),
    ).toBe(true);
    expect(await world.store.record(C1, 1)).toMatchObject({
      state: 'changes',
      at: LATER,
      body: { words: 'less "water"', decisions: [{ page: 'p0' }] },
    });
    expect(await world.store.change(C1, [{ version: 1, from: 'waits', to: 'approved' }], LATER)).toBe(false);
    expect((await world.store.rows(C1))[0]?.state).toBe('changes');
  });
  test('says whose yes it waits for from then on, and why; one its lead approved names nobody, as a draft does, and is read again', async () => {
    const world = await rig();
    await send(world, C1, 'one');
    await world.store.add(C1, record(1, ['one'], { approver: null }), [], request('r1'));
    const his = { approver: 'owner' as const, reasons: [{ code: 'he-said-no', text: 'the owner’s "no"' }] };
    await world.store.change(C1, [{ version: 1, from: 'waits', to: 'changes', words: 'less', judged: his }], LATER);
    expect(await world.store.record(C1, 1)).toMatchObject({
      approver: 'owner',
      body: { ...{ words: 'less' }, reasons: his.reasons },
    });
    await world.store.add(C1, record(2, ['one'], { approver: null }), [], request('r2'));
    await world.store.change(C1, [{ version: 2, from: 'waits', to: 'approved' }], LATER);
    const again = await rig(world.home);
    expect((await again.store.rows(C1)).map(row => [row.state, row.approver])).toEqual([
      ['approved', null],
      ['changes', 'owner'],
    ]);
  });
  test('two together are both made or none', async () => {
    const world = await rig();
    await send(world, C1, 'one');
    await world.store.add(C1, record(1, ['one'], { state: 'approved' }), [], request('r1'));
    await world.store.add(C1, record(2, ['one']), [], request('r2'));
    const swap = [
      { version: 1, from: 'approved', to: 'older' },
      { version: 2, from: 'draft', to: 'approved' },
    ] as const;
    expect(await world.store.change(C1, swap, LATER)).toBe(false);
    expect((await world.store.rows(C1)).map(row => row.state)).toEqual(['waits', 'approved']);
    expect(await world.store.change(C1, [swap[0], { ...swap[1], from: 'waits' }], LATER)).toBe(true);
    // Since when it counts is written with the yes, and stays with it.
    expect((await world.store.record(C1, 2))?.body.since).toBe(LATER);
    expect((await world.store.record(C1, 1))?.body.since).toBeUndefined();
  });
});

describe('parts', () => {
  test('belong to the task that sent them, and are given once a version names them', async () => {
    const world = await rig();
    const sha = await send(world, C1, 'one');
    expect(await world.store.held(C1, [sha])).toEqual([{ sha, bytes: 3, kind: 'page' }]);
    expect(await world.store.held(C2, [sha])).toEqual([]);
    expect(await world.store.part(C1, sha)).toBeUndefined();
    expect(new TextDecoder().decode(await world.store.bytes(C1, sha))).toBe('one');
    expect(await refusal(world.store.bytes(C2, sha))).toContain(
      'cannot be read on this computer right now: C2 has no design part',
    );
    await world.store.add(C1, record(1, ['one']), [], request('r1'));
    expect((await world.store.part(C1, sha))?.part.kind).toBe('page');
    expect(await world.store.part(C2, sha)).toBeUndefined();
  });
  test('a file that was changed or is gone is never given, and is good again when it is sent again', async () => {
    const world = await rig();
    const sha = await send(world, C1, 'one');
    await world.store.add(C1, record(1, ['one']), [], request('r1'));
    await writeFile(join(world.folder, sha), 'another text');
    expect(await refusal(world.store.part(C1, sha))).toContain(
      `cannot be read on this computer right now: the file of design part ${sha} was changed`,
    );
    await rm(join(world.folder, sha));
    expect(await refusal(world.store.part(C1, sha))).toContain(
      `cannot be read on this computer right now: the file of design part ${sha} is gone`,
    );
    await send(world, C1, 'one');
    expect(new TextDecoder().decode((await world.store.part(C1, sha))?.bytes)).toBe('one');
  });
  test('what no version names is cleared after its time; a file another task has stays', async () => {
    const world = await rig();
    const shared = await send(world, C1, 'shared');
    await send(world, C2, 'shared');
    const loose = await send(world, C1, 'loose');
    const fresh = await send(world, C1, 'fresh', LATER);
    await world.store.add(C2, record(1, ['shared']), [], request('r1'));
    await world.store.clearLoose(LATER);
    expect((await world.store.held(C1, [shared, loose, fresh])).map(part => part.sha)).toEqual([fresh]);
    expect((await readdir(world.folder)).toSorted()).toEqual([shared, fresh].toSorted());
    expect((await world.store.part(C2, shared))?.part.bytes).toBe(6);
  });
  test('a task cannot fill the disk with what no version names: the oldest go, and only its own', async () => {
    const world = await rig();
    const large = async (task: TaskId, text: string, at: string): Promise<string> => {
      const sha = shaOf(text);
      await world.store.keep(task, { sha, bytes: 30 * 1024 * 1024, kind: 'page' }, bytes(text), at);
      return sha;
    };
    const other = await large(C2, 'other', AT);
    const named = await large(C1, 'named', AT);
    await world.store.add(C1, record(1, ['named']), [], request('r1'));
    const old = await large(C1, 'old', AT);
    const second = await large(C1, 'second', LATER);
    expect(await world.store.held(C1, [old, second])).toHaveLength(2);
    const third = await large(C1, 'third', '2026-12-28T12:00:00.000Z');
    expect((await world.store.held(C1, [named, old, second, third])).map(part => part.sha).toSorted()).toEqual(
      [named, second, third].toSorted(),
    );
    expect(await world.store.held(C2, [other])).toHaveLength(1);
    expect((await readdir(world.folder)).toSorted()).toEqual([other, named, second, third].toSorted());
  });
});

test('comments are there after a restart, by their number; one that was taken away is gone', async () => {
  const world = await rig();
  const comment = (number: number, state: 'draft' | 'open') => ({
    number,
    page: 'rain',
    sha: shaOf('one'),
    version: 1,
    quote: 'once "a" day',
    nth: 1,
    says: [{ by: 'owner' as const, words: 'twice', at: AT, sent: state === 'open' }],
    state,
  });
  const asked = { page: 'rain' };
  await world.store.putComments(C1, [{ number: 1, comment: comment(1, 'draft') }], AT, {
    caller: 'owner',
    id: 'c1',
    asked,
  });
  await world.store.putComments(C1, [{ number: 2, comment: comment(2, 'draft') }], AT);
  await world.store.putComments(C1, [{ number: 1, comment: comment(1, 'open') }, { number: 2 }], LATER);
  await open.pop()?.close();
  const again = await rig(world.home);
  expect(await again.store.comments(C1)).toEqual([comment(1, 'open')]);
  expect(await again.store.comments(C2)).toEqual([]);
  expect(await again.store.madeBy({ caller: 'owner', id: 'c1', asked })).toBe(1);
});

test('more comments than one read may answer, and a very large one, are all read', async () => {
  const world = await rig();
  const comment = (number: number, words: string, says = 1): DesignComment => ({
    number,
    page: 'rain',
    sha: shaOf('one'),
    version: 1,
    says: Array.from({ length: says }, () => ({ by: 'owner' as const, words, at: AT, sent: true })),
    state: 'open',
  });
  const all = [
    ...Array.from({ length: 130 }, (_, at) => comment(at + 1, `${'"wasser"\n'.repeat(220)}ü`)),
    // As large as one may be, of signs that take the most room in an answer.
    comment(131, '\u0001'.repeat(20_000), 2),
    comment(132, '"'.repeat(20_000), 6),
    comment(133, 'short'),
  ];
  for (const each of all) await world.store.putComments(C1, [{ number: each.number, comment: each }], AT);
  expect(await world.store.comments(C1)).toEqual(all);
});

test('what the owner read last of each page is there after a restart, for that task alone', async () => {
  const world = await rig();
  await world.store.noteRead(C1, { page: 'rain', sha: shaOf('one'), at: AT });
  await world.store.noteRead(C1, { page: 'rain', sha: shaOf('two'), at: LATER });
  await world.store.noteRead(C1, { page: 'beds', sha: shaOf('one'), at: LATER });
  await open.pop()?.close();
  const again = await rig(world.home);
  expect(await again.store.reads(C1)).toEqual([
    { page: 'beds', sha: shaOf('one'), at: LATER },
    { page: 'rain', sha: shaOf('two'), at: LATER },
  ]);
  expect(await again.store.reads(C2)).toEqual([]);
});

test('a state this build does not know is unreadable, never guessed at', async () => {
  const world = await rig();
  await send(world, C1, 'one');
  await world.store.add(C1, record(1, ['one'], { state: 'dreamt' as never }), [], request('r1'));
  const said = await world.store.rows(C1).then(
    () => 'read',
    (error: Error & { detail?: string }) => `${error.message}: ${error.detail ?? ''}`,
  );
  expect(said).toContain('has a state this build does not know');
});

test('a part of a kind this build does not know, and a version whose words are no JSON, are unreadable too', async () => {
  const world = await rig();
  const sha = await send(world, C1, 'one');
  await world.store.add(C1, record(1, ['one']), [], request('r1'));
  await open.pop()?.close();
  const file = new Database(join(world.home, 'state', 'board', 'designs.sqlite'));
  file.run("UPDATE design_parts SET kind = 'film'");
  file.run("UPDATE designs SET body = 'no json'");
  file.close();
  const again = await rig(world.home);
  const said = async (look: Promise<unknown>): Promise<string> => await look.then(() => 'read', String);
  expect(await said(again.store.part(C1, sha))).toContain('cannot be read');
  expect(await said(again.store.record(C1, 1))).toContain('cannot be read');
});

test('a comment this build cannot read is never guessed at', async () => {
  const world = await rig();
  const comment = { number: 1, page: 'rain', sha: shaOf('one'), version: 1, says: [], state: 'dreamt' };
  await world.store.putComments(C1, [{ number: 1, comment: comment as never }], AT);
  const said = await world.store.comments(C1).then(() => 'read', String);
  expect(said).toContain('cannot be read');
});

// The list is loaded only in the database's own thread, which the coverage of this one never sees: here it is loaded itself.
test('the tables in the file are the ones the list makes, one CREATE after the other', async () => {
  const world = await rig();
  expect(await world.store.rows(C1)).toEqual([]);
  await open.pop()?.close();
  const made = new Database(':memory:');
  const file = new Database(join(world.home, 'state', 'board', 'designs.sqlite'), { readonly: true });
  try {
    for (const statement of DESIGNS_DB_SCHEMA) {
      expect(statement).toMatch(/^CREATE (?:TABLE|INDEX) /u);
      made.run(statement);
    }
    const listed = (db: Database) =>
      db
        .query<{ name: string; sql: string }, []>(
          "SELECT name, sql FROM sqlite_master WHERE name LIKE 'design%' AND sql IS NOT NULL ORDER BY name",
        )
        .all();
    expect(listed(made).map(each => each.name)).toEqual([
      'design_comments',
      'design_parts',
      'design_parts_loose',
      'design_parts_sha',
      'design_reads',
      'designs',
    ]);
    expect(listed(file)).toEqual(listed(made));
  } finally {
    made.close();
    file.close();
  }
});
