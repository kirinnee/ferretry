/**
 * Work wiring E22: what the two indexes are made under, proved over the REAL vault redaction composed with the typed values the way the
 * daemon composes it (`VaultRedaction` over the vault, `EphemeralValues` composed in, `savedRedaction` for the index), the real
 * agenda store on its worker and the board's index on a real SQLite file.
 *
 * - The indexes are made under EVERY DURABLE saved value (the vault's secrets AND the Accounts logins' passwords and 2FA seeds), named by ONE
 *   identity over both stores' sealed entries: a value typed into a ferret, the end of its window and a restart of the daemon leave search
 *   ready, never `building`; a value that is saved, changed or deleted by ANY writer (an older binary after a rollback, with no field of ours)
 *   makes it `building` and then ready again. A declared store that cannot be opened indexes nothing (fail closed).
 * - A search is no way to ask the saved values one character at a time: no prefix finds one and no FTS table holds one.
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
import { DeclaredMaskSource } from '../../../../../core/vault/daemon/lib/secrets/mask-source.ts';
import { savedRedaction } from '../../../../../core/vault/daemon/lib/secrets/saved-redaction.ts';
import { sealedIdentity } from '../../../../../core/vault/daemon/lib/secrets/sealed-identity.ts';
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
const homeOf = (): SealedFiles & { readonly text: Map<string, string> } => {
  // The key file exists (the real store refuses ciphertext without one); the fake cipher never reads it.
  const text = new Map<string, string>([['key', 'k']]);
  return { text, readText: async file => text.get(file), writeText: async (file, body) => void text.set(file, body) };
};

/**
 * What the Accounts plugin holds, as the Vault asks it (its `RedactionSources` provider): the saved logins and seeds by label, and the identity of
 * its sealed entries (ids and ciphertext, computed as the kernel's sealed document computes it). `state.provider` is what the hook answers.
 */
const accountsOf = (initial: Record<string, string> = {}) => {
  const sealed: Record<string, { iv: string; ciphertext: string }> = {};
  const values = new Map<string, string>();
  const staged = new Map<string, string>();
  const add = (label: string, value: string): void => {
    values.set(label, value);
    sealed[label] = { iv: 'iv', ciphertext: [...value].reverse().join('') };
  };
  for (const [label, value] of Object.entries(initial)) add(label, value);
  const state: { provider: 'unavailable' | 'live' } = { provider: 'live' };
  const source = new DeclaredMaskSource(() =>
    state.provider === 'unavailable'
      ? 'unavailable'
      : {
          values: async () => new Map([...values, ...staged]),
          durableValues: async () => values,
          identity: async () => sealedIdentity(sealed),
        },
  );
  return { add, source, state, staged };
};

/** One daemon process: the vault over `files`, and the redaction the kernel hands every plugin, composed with the typed values as the daemon does. */
const processOver = (files: SealedFiles, held: EphemeralValues, accounts = accountsOf()) => {
  const store = new FileSecretDocumentStore(files);
  const cipher = new FakeSecretCipher();
  const vault = new SecretVault(store, cipher);
  const sources = combinedValues(vault, accounts.source);
  const durable = combinedValues(vault, { values: async () => await accounts.source.durableValues() });
  const masks = new EphemeralAwareRedactor(new SecretRedactor(sources), held);
  const redaction = new VaultRedaction(
    sources,
    scrub => masks.scope(scrub),
    savedRedaction(durable, { vault, contributed: accounts.source }),
  );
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

describe('what the indexes are made under: every durable saved value, by one identity of both stores', () => {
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

/** Every row of an FTS table and its shadow tables, as one string: what the index holds. */
const dumped = (tables: (sql: string) => readonly unknown[], name: string): string => {
  const names = tables(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '${name}%'`).map(
    row => (row as { name: string }).name,
  );
  return JSON.stringify(names.map(each => tables(`SELECT * FROM ${each}`)));
};
const askTables = async (): Promise<(sql: string) => readonly unknown[]> => {
  const names = (
    await rig.store().rows<{ name: string }>({
      sql: "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'asks_fts%' LIMIT 100",
      params: [],
    })
  ).map(row => row.name);
  const held = new Map<string, readonly unknown[]>();
  for (const name of names)
    held.set(name, await rig.store().rows({ sql: `SELECT * FROM ${name} LIMIT 100000`, params: [] }));
  return sql => {
    const wanted = /FROM (\w+)$/u.exec(sql)?.[1];
    return sql.includes('sqlite_master') ? names.map(name => ({ name })) : (held.get(wanted ?? '') ?? []);
  };
};

const LOGIN = 'Zq7hunterPassword9XkW';
const SEED = 'JBSWY3DPEHPK3PXPseedvalue';
const NEW_LOGIN = 'Mv4brandNewLoginPw77Q';

/** An ask and a task that both carry every value in their text, plus a plain word that finds them. */
const holding = async (word: string, values: readonly string[]) => {
  const text = `the ${word} notes: ${values.join(' and ')} end`;
  const ask = await insertAsk(`${word} agenda`, text);
  const db = boardDb();
  put(db, boardTask({ id: 'F9', title: `${word} task`, brief: text }));
  return { ask: `A${String(ask)}`, db };
};

describe('a saved login password and 2FA seed are masked into BOTH indexes (the reviewer probe)', () => {
  test('no prefix of a value finds a task or an ask, and no FTS table holds one', async () => {
    const held = new EphemeralValues({ now: () => 1_000 });
    const accounts = accountsOf({ 'login:L1:password': LOGIN, '2fa:L1': SEED });
    const files = homeOf();
    const { directory, redaction } = processOver(files, held, accounts);
    // Named so that no word of the marker (`[redacted:ALPHA]`) is a prefix of a value searched below.
    await directory.put('ALPHA', FIRST);
    const { ask, db } = await holding('quokka', [LOGIN, SEED, FIRST]);
    const asks = asksSearchOver(redaction);
    const tasks = taskSearchOver(db, redaction);
    await made(asks, tasks);

    // The plain word finds both: the rows ARE indexed.
    expect(await askIds(asks, 'quokka')).toEqual({ building: false, ids: [ask] });
    expect(await taskIds(tasks, 'quokka')).toEqual({ building: false, ids: ['F9'] });
    for (const value of [LOGIN, SEED, FIRST]) {
      for (const prefix of [value.slice(0, 6), value.slice(0, 12), value]) {
        // The agenda of this file's other tests shares one store: only THIS ask matters (a marker's name is a word too).
        const found = await askIds(asks, prefix);
        expect(found.building).toBe(false);
        expect(found.ids).not.toContain(ask);
        expect(await taskIds(tasks, prefix)).toEqual({ building: false, ids: [] });
      }
    }
    const board = dumped(sql => db.query(sql).all(), 'tasks_fts').toLowerCase();
    const agenda = dumped(await askTables(), 'asks_fts').toLowerCase();
    for (const value of [LOGIN, SEED, FIRST]) {
      expect(board).not.toContain(value.toLowerCase());
      expect(agenda).not.toContain(value.toLowerCase());
    }
    expect(board).toContain('quokka');
    expect(agenda).toContain('quokka');
  });

  test('a declared Accounts store that cannot be opened indexes nothing: building, never unmasked text', async () => {
    const held = new EphemeralValues({ now: () => 1_000 });
    const accounts = accountsOf({ 'login:L1:password': LOGIN });
    accounts.state.provider = 'unavailable';
    const { redaction } = processOver(homeOf(), held, accounts);
    const { ask, db } = await holding('pangolin', [LOGIN]);
    const asks = asksSearchOver(redaction);
    const tasks = taskSearchOver(db, redaction);
    asks.kick();
    tasks.kick();
    await asks.settled();
    await tasks.settled();
    // A search that cannot name the durable mask stays building; the job wrote nothing of either row.
    expect(await taskIds(tasks, 'pangolin')).toEqual({ building: true, ids: [] });
    expect(await askIds(asks, 'pangolin')).toEqual({ building: true, ids: [] });
    expect(dumped(sql => db.query(sql).all(), 'tasks_fts').toLowerCase()).not.toContain('pangolin');
    expect(dumped(await askTables(), 'asks_fts').toLowerCase()).not.toContain('pangolin');
    expect(dumped(await askTables(), 'asks_fts').toLowerCase()).not.toContain(LOGIN.toLowerCase());
    // The store comes back (a job that failed is retried after a pause: a fresh search stands for that): the indexes are made, masked.
    accounts.state.provider = 'live';
    const askAgain = asksSearchOver(redaction);
    const taskAgain = taskSearchOver(db, redaction);
    await made(askAgain, taskAgain);
    expect(await taskIds(taskAgain, 'pangolin')).toEqual({ building: false, ids: ['F9'] });
    expect(await taskIds(taskAgain, LOGIN.slice(0, 6))).toEqual({ building: false, ids: [] });
    expect((await askIds(askAgain, 'pangolin')).ids).toContain(ask);
    expect((await askIds(askAgain, LOGIN.slice(0, 6))).ids).not.toContain(ask);
  });

  test('a login Accounts saves afterwards makes both indexes building, and is masked once they are made again; no change, no rebuild', async () => {
    const held = new EphemeralValues({ now: () => 1_000 });
    const accounts = accountsOf({ 'login:L1:password': LOGIN });
    const files = homeOf();
    const { redaction } = processOver(files, held, accounts);
    const { ask, db } = await holding('numbat', [LOGIN, NEW_LOGIN]);
    const asks = asksSearchOver(redaction);
    const tasks = taskSearchOver(db, redaction);
    await made(asks, tasks);
    // Until it is saved the new password is plain text like any other word: it finds the rows.
    expect(await taskIds(tasks, NEW_LOGIN.slice(0, 6))).toEqual({ building: false, ids: ['F9'] });
    expect(await askIds(asks, NEW_LOGIN.slice(0, 6))).toEqual({ building: false, ids: [ask] });

    accounts.add('login:L2:password', NEW_LOGIN);
    expect(await taskIds(tasks, 'numbat')).toEqual({ building: true, ids: [] });
    expect(await askIds(asks, 'numbat')).toEqual({ building: true, ids: [] });
    await made(asks, tasks);
    expect(await taskIds(tasks, 'numbat')).toEqual({ building: false, ids: ['F9'] });
    expect(await askIds(asks, 'numbat')).toEqual({ building: false, ids: [ask] });
    expect(await taskIds(tasks, NEW_LOGIN.slice(0, 6))).toEqual({ building: false, ids: [] });
    expect(await askIds(asks, NEW_LOGIN.slice(0, 6))).toEqual({ building: false, ids: [] });

    // A restart with nothing changed in either store: ready at once, with no job run.
    const restarted = processOver(files, held, accounts);
    expect(await taskIds(taskSearchOver(db, restarted.redaction), 'numbat')).toEqual({ building: false, ids: ['F9'] });
    expect(await askIds(asksSearchOver(restarted.redaction), 'numbat')).toEqual({ building: false, ids: [ask] });
  });
});

describe('an older binary changes the vault after a rollback', () => {
  const REMOVED = 'removedvalue8842qxz';
  const ADDED = 'addedvalue3917mnb';
  test('one secret removed AND one added, with no field of ours kept: both indexes go building, then ready, and the added value is masked', async () => {
    const held = new EphemeralValues({ now: () => 1_000 });
    const files = homeOf();
    const upgraded = processOver(files, held);
    await upgraded.directory.put('ALPHA', FIRST);
    await upgraded.directory.put('BETA', REMOVED);
    const { ask, db } = await holding('wombat', [REMOVED, ADDED]);
    const asks = asksSearchOver(upgraded.redaction);
    const tasks = taskSearchOver(db, upgraded.redaction);
    await made(asks, tasks);
    expect(await taskIds(tasks, REMOVED.slice(0, 8))).toEqual({ building: false, ids: [] });
    expect(await taskIds(tasks, ADDED.slice(0, 8))).toEqual({ building: false, ids: ['F9'] });

    // The previous binary rewrites vault.json in its own format: BETA is gone, GAMMA is new.
    const older = homeOf();
    const previous = processOver(older, held);
    await previous.directory.put('ALPHA', FIRST);
    await previous.directory.put('GAMMA', ADDED);
    files.text.set('vault', older.text.get('vault') ?? '');
    expect(JSON.parse(files.text.get('vault') ?? '{}').revision).toBeUndefined();

    // The upgrade comes back: nothing is trusted until it is made again, then the removed value is plain and the added one masked.
    const reopened = processOver(files, held);
    const askAgain = asksSearchOver(reopened.redaction);
    const taskAgain = taskSearchOver(db, reopened.redaction);
    expect(await taskIds(taskAgain, 'wombat')).toEqual({ building: true, ids: [] });
    expect(await askIds(askAgain, 'wombat')).toEqual({ building: true, ids: [] });
    await made(askAgain, taskAgain);
    expect(await taskIds(taskAgain, 'wombat')).toEqual({ building: false, ids: ['F9'] });
    expect(await askIds(askAgain, 'wombat')).toEqual({ building: false, ids: [ask] });
    expect(await taskIds(taskAgain, REMOVED.slice(0, 8))).toEqual({ building: false, ids: ['F9'] });
    expect(await askIds(askAgain, REMOVED.slice(0, 8))).toEqual({ building: false, ids: [ask] });
    expect(await taskIds(taskAgain, ADDED.slice(0, 8))).toEqual({ building: false, ids: [] });
    expect(await askIds(askAgain, ADDED.slice(0, 8))).toEqual({ building: false, ids: [] });

    // And a restart with the same entries stays ready.
    const again = processOver(files, held);
    expect(await taskIds(taskSearchOver(db, again.redaction), 'wombat')).toEqual({ building: false, ids: ['F9'] });
    expect(await askIds(asksSearchOver(again.redaction), 'wombat')).toEqual({ building: false, ids: [ask] });
  });
});

test('a staged seed changes no durable identity and answers are masked; saving it rebuilds both indexes without plain seed', async () => {
  const seed = 'JBSWY3DPEHPK3PXPSTAGEDXXXX';
  const held = new EphemeralValues({ now: () => 1_000 });
  const accounts = accountsOf();
  const { redaction } = processOver(homeOf(), held, accounts);
  const identity = await redaction.saved?.version();
  accounts.staged.set('2fa:stage:S1', seed);
  expect(await redaction.saved?.version()).toBe(identity);
  const { ask, db } = await holding('echidna', [seed]);
  const asks = asksSearchOver(redaction);
  const tasks = taskSearchOver(db, redaction);
  await made(asks, tasks);
  const service = buildSearch({
    asks: {
      find: async () => {
        throw new Error('never list');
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
  const answer = await service.search(WorkSearchQuerySchema.parse({ q: seed }));
  expect(answer.hits.map(hit => hit.id).toSorted()).toEqual([ask, 'F9']);
  expect(JSON.stringify(answer)).not.toContain(seed);
  expect(await taskIds(tasks, 'echidna')).toEqual({ building: false, ids: ['F9'] });
  accounts.add('login:L1:totp', seed);
  accounts.staged.clear();
  expect(await redaction.saved?.version()).not.toBe(identity);
  expect(await taskIds(tasks, 'echidna')).toEqual({ building: true, ids: [] });
  expect(await askIds(asks, 'echidna')).toEqual({ building: true, ids: [] });
  await made(asks, tasks);
  expect(await taskIds(tasks, seed.slice(0, 12))).toEqual({ building: false, ids: [] });
  expect((await askIds(asks, seed.slice(0, 12))).ids).not.toContain(ask);
  expect(dumped(sql => db.query(sql).all(), 'tasks_fts')).not.toContain(seed);
  expect(dumped(await askTables(), 'asks_fts')).not.toContain(seed);
});
