/**
 * Work wiring E22: what the two indexes are made under, proved over the REAL vault redaction composed with the typed values the way the
 * daemon composes it (`VaultRedaction` over the vault, `EphemeralValues` composed in, `savedRedaction` for the index), the real
 * agenda store on its worker and the board's index on a real SQLite file.
 *
 * - The indexes are made under the vault's SAVED secrets, named by the vault's DURABLE version: a value typed into a ferret, the end of
 *   its window and a restart of the daemon (a new process key) leave search ready, never `building`; a secret that is saved makes it
 *   `building` and then ready again.
 * - A typed value is masked in the ANSWER, with the live scope: the title and the excerpt.
 */
import { Database } from 'bun:sqlite';
import { afterAll, describe, expect, test } from 'bun:test';
import type { Clock } from '@ferretry/kernel/contract';
import { systemClock } from '@ferretry/kernel/host';
import { err, ok } from '@ferretry/std';
import { AskSearch } from '../../../../../core/asks/daemon/find/search.ts';
import { asksRig } from '../../../../../core/asks/tests/support/daemon/asks-db-rig.ts';
import { write } from '../../../../../core/asks/tests/support/daemon/find-rig.ts';
import { FileSecretDocumentStore } from '../../../../../core/vault/daemon/adapters/secrets/file-secret-document-store.ts';
import type { SealedFiles } from '../../../../../core/vault/daemon/adapters/secrets/kernel-sealed-files.ts';
import { EphemeralAwareRedactor } from '../../../../../core/vault/daemon/lib/inputs/ephemeral-redactor.ts';
import { EphemeralValues } from '../../../../../core/vault/daemon/lib/inputs/ephemeral-values.ts';
import { VaultRedaction } from '../../../../../core/vault/daemon/lib/secrets/read-scope.ts';
import { combinedValues, SecretRedactor } from '../../../../../core/vault/daemon/lib/secrets/redaction.ts';
import { savedRedaction } from '../../../../../core/vault/daemon/lib/secrets/saved-redaction.ts';
import { SecretDirectory, SecretVault } from '../../../../../core/vault/daemon/lib/secrets/vault.ts';
import { FakeSecretCipher } from '../../../../../core/vault/tests/unit/daemon/support.ts';
import { buildSearch } from '../../../../conversation/daemon/search/index.ts';
import { WorkSearchQuerySchema } from '../../../../conversation/contract/index.ts';
import type { Task } from '../../../contract/index.ts';
import { BOARD_DB_SCHEMA } from '../../../daemon/adapters/store/board-db-schema.ts';
import { INSERT_TASK_SQL } from '../../../daemon/adapters/store/board-db-sql.ts';
import { cardParams, cardRow } from '../../../daemon/adapters/store/card-rows.ts';
import { TaskSearch } from '../../../daemon/adapters/store/task-search.ts';
import { BoardWorkSource } from '../../../daemon/adapters/work-source.ts';
import { boardTask } from '../../support/board.ts';

const rig = await asksRig();
afterAll(async () => await rig.dispose());

const NOW_MS = Date.parse('2026-12-10T12:00:00.000Z');
const FIRST = 'first-saved-secret-0123456789';
const SECOND = 'second-saved-secret-9876543210';
const TYPED = 'typedword4821';
const noBoard = { snapshot: async () => ({ cards: [], laneSets: new Map() }) };
const SCHEMA_CLOCK = { now: () => '2026-01-01T00:00:00.000Z' } as unknown as Clock;
const clock = {
  now: () => '2030-01-01T00:00:00.000Z',
  nowMs: () => Date.now(),
  after: (ms: number, fn: () => void) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

/** The sealed files of one state home, in memory: a second daemon over the same object is a restart. */
const homeOf = (): SealedFiles => {
  // The key file exists (the real store refuses ciphertext without one); the fake cipher never reads it.
  const text = new Map<string, string>([['key', 'k']]);
  return { readText: async file => text.get(file), writeText: async (file, body) => void text.set(file, body) };
};

/** One daemon process: the vault over `files`, and the redaction the kernel hands every plugin, composed with the typed values as the daemon does. */
const processOver = (files: SealedFiles, held: EphemeralValues) => {
  const store = new FileSecretDocumentStore(files);
  const cipher = new FakeSecretCipher();
  const vault = new SecretVault(store, cipher);
  const sources = combinedValues(vault);
  const masks = new EphemeralAwareRedactor(new SecretRedactor(sources), held);
  const redaction = new VaultRedaction(sources, scrub => masks.scope(scrub), savedRedaction(vault));
  return { directory: new SecretDirectory(store, cipher, SCHEMA_CLOCK), redaction };
};

const boardDb = (): Database => {
  const db = new Database(':memory:');
  for (const statement of BOARD_DB_SCHEMA) db.run(statement);
  return db;
};
const put = (db: Database, task: Task): void => {
  db.run(INSERT_TASK_SQL, cardParams(cardRow(task, 'active', () => true)) as never);
};
const mutateOf =
  (db: Database) =>
  async (mutation: {
    readonly statements: readonly { readonly sql: string; readonly params?: readonly unknown[] }[];
  }) => {
    try {
      db.transaction(() => {
        for (const statement of mutation.statements) db.run(statement.sql, (statement.params ?? []) as never);
      })();
      return ok({ replayed: false, result: 'null', version: 1, statements: [] } as never);
    } catch (error) {
      return err({ kind: 'failed', message: String(error) } as never);
    }
  };
const taskSearchOver = (db: Database, redaction: VaultRedaction): TaskSearch =>
  new TaskSearch(
    {
      page: async (sql, params) => ok(db.query(sql).all(...((params ?? []) as never[])) as never),
      mutate: mutateOf(db) as never,
    },
    { clock: systemClock(), ...(redaction.saved === undefined ? {} : { mask: redaction.saved }) } as never,
  );
const asksSearchOver = (redaction: VaultRedaction): AskSearch =>
  new AskSearch({ store: rig.store(), clock, redaction });

/** An ask written straight into the table (no service job runs: the searches under test own the index). */
let next = 5000;
const insertAsk = async (title: string, why = 'plain'): Promise<number> => {
  next += 1;
  await write(rig, [
    {
      sql: `INSERT INTO asks (id, kind, title, why, about_kind, raised_by, raiser, raised_at, summary, wording)
            VALUES (?, 'yesno', ?, ?, 'machine', 'daemon', 'plugin-a', '2030-01-01T00:00:00.000Z', 's', 'w')`,
      params: [next, title, why],
    },
  ]);
  return next;
};

const made = async (asks: AskSearch, tasks: TaskSearch): Promise<void> => {
  asks.kick();
  tasks.kick();
  await asks.settled();
  await tasks.settled();
};
const askIds = async (asks: AskSearch, q: string) => {
  const answer = await asks.search({ q });
  return { building: answer.building === true, ids: answer.hits.map(hit => hit.ask.id as string) };
};
const taskIds = async (tasks: TaskSearch, q: string) => {
  const answer = await tasks.find({ q, state: 'all', limit: 10, deadline: { remainingMs: () => 10_000 } });
  return { building: answer.building === true, ids: answer.rows.map(row => row.id) };
};

describe('what the indexes are made under: the saved secrets, by the vault’s durable version', () => {
  test('a typed value, the end of its window and a restart leave search ready on both stores; a saved secret makes it building, then ready', async () => {
    let now = 1_000;
    const held = new EphemeralValues({ now: () => now });
    const files = homeOf();
    const first = processOver(files, held);
    await first.directory.put('FIRST', FIRST);
    const agenda = await insertAsk('Okapi census ask', `the key is ${FIRST} and plain words`);
    const db = boardDb();
    put(db, boardTask({ id: 'F1', title: 'Okapi census task', brief: `the key is ${FIRST} and plain words` }));
    const asks = asksSearchOver(first.redaction);
    const tasks = taskSearchOver(db, first.redaction);
    expect(await askIds(asks, 'okapi')).toEqual({ building: true, ids: [] });
    expect(await taskIds(tasks, 'okapi')).toEqual({ building: true, ids: [] });
    await made(asks, tasks);
    expect(await askIds(asks, 'okapi')).toEqual({ building: false, ids: [`A${String(agenda)}`] });
    expect(await taskIds(tasks, 'okapi')).toEqual({ building: false, ids: ['F1'] });
    // The saved secret is in no index row.
    expect(await askIds(asks, FIRST)).toEqual({ building: false, ids: [] });
    expect(await taskIds(tasks, FIRST)).toEqual({ building: false, ids: [] });

    // A value is typed into some ferret's terminal, and its window ends: nothing is made again.
    held.hold('some-other-session', 'yes', 'A7', 600);
    expect(await askIds(asks, 'okapi')).toMatchObject({ building: false });
    expect(await taskIds(tasks, 'okapi')).toMatchObject({ building: false });
    now += 700_000;
    expect(await askIds(asks, 'okapi')).toMatchObject({ building: false });
    expect(await taskIds(tasks, 'okapi')).toMatchObject({ building: false });

    // A daemon restart: a new process, with the same saved secrets. Its indexes are current at once, with no job run.
    const restarted = processOver(files, held);
    const askAgain = asksSearchOver(restarted.redaction);
    const taskAgain = taskSearchOver(db, restarted.redaction);
    expect(await askIds(askAgain, 'okapi')).toEqual({ building: false, ids: [`A${String(agenda)}`] });
    expect(await taskIds(taskAgain, 'okapi')).toEqual({ building: false, ids: ['F1'] });

    // A secret is saved: both indexes are behind until their jobs have masked the text again.
    await restarted.directory.put('SECOND', SECOND);
    expect(await askIds(askAgain, 'okapi')).toEqual({ building: true, ids: [] });
    expect(await taskIds(taskAgain, 'okapi')).toEqual({ building: true, ids: [] });
    await made(askAgain, taskAgain);
    expect(await askIds(askAgain, 'okapi')).toEqual({ building: false, ids: [`A${String(agenda)}`] });
    expect(await taskIds(taskAgain, 'okapi')).toEqual({ building: false, ids: ['F1'] });
  });
});

describe('a typed value is masked in the answer, with the live scope', () => {
  test('the title and the excerpt of an agenda hit and of a task hit show the marker, and the word is findable but never shown', async () => {
    const held = new EphemeralValues({ now: () => 1_000 });
    const files = homeOf();
    const { redaction } = processOver(files, held);
    const ask = await insertAsk(`Tapir ${TYPED} agenda item`, `the line has ${TYPED} in it`);
    const db = boardDb();
    put(db, boardTask({ id: 'F2', title: `Tapir ${TYPED} task`, brief: `the brief has ${TYPED} in it` }));
    const asks = asksSearchOver(redaction);
    const tasks = taskSearchOver(db, redaction);
    await made(asks, tasks);
    held.hold('some-session', TYPED, 'A7', 600);
    const service = buildSearch({
      asks: {
        find: async () => {
          throw new Error('a search never lists the asks');
        },
        show: async () => undefined,
        search: async (q: never, o?: never) => await asks.search(q, o),
      } as never,
      redaction,
      sources: () => [
        new BoardWorkSource(noBoard, {
          find: async request => await tasks.find(request),
          excerpts: async (ids, q, deadline) => await tasks.excerpts(ids, q, deadline),
          laneSets: async () => new Map(),
        }),
      ],
      now: () => NOW_MS,
      warn: () => undefined,
    }).service;
    const answer = await service.search(WorkSearchQuerySchema.parse({ q: TYPED }));
    expect(answer.hits.map(hit => hit.id).toSorted()).toEqual([`A${String(ask)}`, 'F2']);
    expect(answer).not.toHaveProperty('building');
    expect(JSON.stringify(answer)).not.toContain(TYPED);
    expect(JSON.stringify(answer)).toContain('redacted');
  });
});
