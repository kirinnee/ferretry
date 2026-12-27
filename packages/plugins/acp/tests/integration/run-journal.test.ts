import { describe, expect, test } from 'bun:test';
import type { SealedDocumentHandle } from '@ferretry/core-vault/contract';
import type { FerretId, Redaction, StatePort } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import {
  ACP_HIGH_SEQ,
  ACP_RUNS,
  ACP_TOOL_IDS,
  ACP_TRANSCRIPTS,
  type AcpRecord,
  type AcpRun,
  RunDoesNotFitError,
  RunTornError,
  type SavedAsk,
} from '../../contract/index.ts';
import { StateRunJournals } from '../../daemon/adapters/run-journal.ts';
import { RunSecrets } from '../../daemon/adapters/run-secrets.ts';
import { TranscriptFiles } from '../../daemon/adapters/transcripts.ts';
import { realClock } from '../support/clock.ts';

const AT = '2026-12-26T20:00:00.000Z';
const FERRET = 'ferret-a' as FerretId;
const NAME = `${FERRET}.0123456789abcdef`;
const VALUE = 'sk-live-ABC123-not-real';
const ESCAPED_VALUE = 'quote"d-not-real';
const RENEWED = 'sk-new-XYZ789-not-real';
const VAULT_VALUE = 'vault-held-not-real';

const said = (text: string, extra: Partial<AcpRecord> = {}): AcpRecord =>
  ({ v: 1, at: AT, kind: 'assistant', text, ...extra }) as AcpRecord;
const run0: AcpRun = {
  v: 1,
  generation: 'gen-1',
  pid: 4242,
  start: 777,
  handle: 'handle-1',
  startedAt: AT,
  harness: 'demo',
  sessionId: 'session-1',
  transcript: NAME,
  life: 1,
  place: 0,
  asks: [],
  queue: [],
};
const placed =
  (place: number) =>
  (run: AcpRun): AcpRun => ({ ...run, place });

/** The Vault's sealed document, in memory: names to text. */
function sealedFake() {
  const map = new Map<string, string>();
  const control = {
    closed: false,
    /** Seen at every put: what the run file was when the values were sealed. */
    onPut: undefined as ((name: string) => void) | undefined,
    /** A put waits for this after its entry is in. */
    hold: undefined as Promise<void> | undefined,
    /** The next get waits for this (once): a read of the old values that has not written yet. */
    holdGet: undefined as Promise<void> | undefined,
    getting: false,
  };
  const gate = (): void => {
    if (control.closed) throw new Error('the Vault is closed');
  };
  const handle = {
    names: async () => (gate(), [...map.keys()]),
    put: async (name: string, value: string | Uint8Array) => {
      gate();
      control.onPut?.(name);
      map.set(name, String(value));
      await control.hold;
    },
    get: async (name: string) => {
      gate();
      const held = control.holdGet;
      if (held !== undefined) {
        control.holdGet = undefined;
        control.getting = true;
        await held;
      }
      return map.get(name);
    },
    getBytes: async (_name: string) => (gate(), undefined),
    delete: async (name: string) => (gate(), map.delete(name)),
  } as unknown as SealedDocumentHandle;
  return { map, control, handle };
}

interface Faults {
  /** Counts the writes that matter: a run file or a non-empty append. */
  count: number;
  /** The process "dies" before write number `killAt`: it and every later one throw (no disk code). */
  killAt: number | undefined;
  /** This many appends fail with `ENOSPC` first. */
  full: number;
  /** This many writes of the run file fail with a code. */
  runFile: number;
  /** Makes the Vault's masker fail. */
  masker: number;
  /** The next write of the run file waits for this after it is asked for (a step in the middle of a write). */
  hold: Promise<void> | undefined;
  /** Set when that write is waiting. */
  holding: boolean;
  /** The run folder cannot be listed. */
  list: boolean;
  /** This many measurements of where the chat file ends fail with a code. */
  measure: number;
}

function world() {
  const folder = new MemoryStateFolder();
  const base = folder.port([ACP_TRANSCRIPTS, ACP_RUNS, ACP_HIGH_SEQ, ACP_TOOL_IDS]);
  const sealed = sealedFake();
  const faults: Faults = {
    count: 0,
    killAt: undefined,
    full: 0,
    runFile: 0,
    masker: 0,
    hold: undefined,
    holding: false,
    list: false,
    measure: 0,
  };
  const vault = { closed: false };
  const redaction: Redaction = {
    read: async fn => {
      if (vault.closed) throw new Error('the Vault is closed');
      if (faults.masker > 0) {
        faults.masker -= 1;
        throw new Error('the masker failed');
      }
      return await fn({ text: (text: string) => text.split(VAULT_VALUE).join('[x]') } as never);
    },
  };
  const die = (): void => {
    faults.count += 1;
    if (faults.killAt !== undefined && faults.count >= faults.killAt) throw new Error('killed');
  };
  const state = {
    ...base,
    write: (async (file: never, value: never, name?: string) => {
      if ((file as unknown) === ACP_RUNS) {
        die();
        const held = faults.hold;
        if (held !== undefined) {
          faults.hold = undefined;
          faults.holding = true;
          await held;
        }
        if (faults.runFile > 0) {
          faults.runFile -= 1;
          throw Object.assign(new Error('no space'), { code: 'EIO' });
        }
      }
      return await (base.write as (...args: unknown[]) => Promise<unknown>)(file, value, name);
    }) as StatePort['write'],
    list: (async (file: never) => {
      if (faults.list) throw new Error('the folder cannot be read');
      return await (base.list as (...args: unknown[]) => Promise<unknown>)(file);
    }) as StatePort['list'],
    appendAll: (async (file: never, entries: readonly unknown[], name?: string) => {
      if (entries.length === 0 && faults.measure > 0) {
        faults.measure -= 1;
        throw Object.assign(new Error('io'), { code: 'EIO' });
      }
      if (entries.length > 0) {
        die();
        if (faults.full > 0) {
          faults.full -= 1;
          throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
        }
      }
      return await (base.appendAll as (...args: unknown[]) => Promise<unknown>)(file, entries, name);
    }) as StatePort['appendAll'],
  } as unknown as StatePort;
  /** A new daemon over the same disk. */
  const boot = () => {
    const transcripts = new TranscriptFiles(realClock, state, redaction, {
      after: (ms, run) => {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      },
      delaysMs: [1],
    });
    const journals = new StateRunJournals({
      state,
      transcripts,
      secrets: new RunSecrets(sealed.handle),
      redaction,
      clock: realClock,
      retry: {
        after: (ms, run) => {
          const timer = setTimeout(run, ms);
          return () => clearTimeout(timer);
        },
        delaysMs: [1],
      },
    });
    return { transcripts, journals };
  };
  const texts = async (): Promise<string[]> =>
    (await base.records(ACP_TRANSCRIPTS, NAME)).records.map(
      record => (record as { text?: string }).text ?? record.kind,
    );
  const raw = (): string => folder.raw(ACP_TRANSCRIPTS, NAME) ?? '';
  return { folder, base, state, sealed, faults, vault, boot, texts, raw };
}

const until = async (done: () => boolean): Promise<void> => {
  for (let turn = 0; turn < 400 && !done(); turn += 1) await new Promise(resolve => setTimeout(resolve, 3));
  expect(done()).toBe(true);
};
const STEPS = 6;
const MESSAGES = Array.from({ length: STEPS }, (_, index) => `message ${index}`);

describe('a run is journaled: its records and its place are both in, or neither', () => {
  test('U killed before every write in turn, the next daemon joins and the chat file is the undisturbed one: 0 lost, 0 double', async () => {
    for (let killAt = 1; killAt <= 16; killAt += 1) {
      const w = world();
      w.faults.killAt = killAt;
      const first = w.boot();
      let journal = await first.journals.create(run0, [VALUE]).catch(() => 'unavailable' as const);
      if (journal !== 'unavailable') {
        for (let index = 0; index < STEPS; index += 1) {
          const done = await journal.commit([said(MESSAGES[index] as string)], placed((index + 1) * 100)).then(
            () => true,
            () => false,
          );
          if (!done) break;
        }
        await journal.settled().catch(() => undefined);
      }
      // the process is gone: a new one over the same disk
      w.faults.killAt = undefined;
      const second = w.boot();
      const opened = await second.journals.open(FERRET);
      let from = 0;
      if (opened.kind === 'open') {
        journal = opened.journal;
        from = journal.run.place / 100;
      } else {
        expect(opened.kind).toBe('none');
        const again = await second.journals.create(run0, [VALUE]);
        expect(again).not.toBe('unavailable');
        journal = again as Exclude<typeof again, 'unavailable'>;
      }
      for (let index = from; index < STEPS; index += 1)
        await journal.commit([said(MESSAGES[index] as string)], placed((index + 1) * 100));
      await journal.settled();
      expect({ killAt, texts: await w.texts() }).toEqual({ killAt, texts: MESSAGES });
      expect(journal.run.place).toBe(STEPS * 100);
    }
  });

  test('U a step with no record and no change writes nothing; a change alone is one write of the run file', async () => {
    const w = world();
    const journal = (await w.boot().journals.create(run0, [])) as Exclude<
      Awaited<ReturnType<StateRunJournals['create']>>,
      'unavailable'
    >;
    const before = w.faults.count;
    await journal.commit([], run => run);
    expect(w.faults.count).toBe(before);
    await journal.commit([], placed(7));
    expect(w.faults.count).toBe(before + 1);
    expect(journal.run.place).toBe(7);
    expect(await journal.settled()).toBe(7);
    expect(w.raw()).toBe('');
  });

  test('U settled writes the run file once, and not again while nothing moved', async () => {
    const w = world();
    const journal = (await w.boot().journals.create(run0, [])) as Exclude<
      Awaited<ReturnType<StateRunJournals['create']>>,
      'unavailable'
    >;
    await journal.commit([said('a')], placed(10));
    const before = w.faults.count;
    expect(await journal.settled()).toBe(10);
    expect(w.faults.count).toBe(before + 1);
    expect(await journal.settled()).toBe(10);
    expect(w.faults.count).toBe(before + 1);
  });

  test('U a record written by another hand, or a step cut short, reads as torn; so does a step after it', async () => {
    const w = world();
    const first = w.boot();
    const journal = (await first.journals.create(run0, [])) as Exclude<
      Awaited<ReturnType<StateRunJournals['create']>>,
      'unavailable'
    >;
    await journal.commit([said('a')], placed(10));
    await journal.settled();
    // an older version went on in the same file
    await w.base.append(ACP_TRANSCRIPTS, said('written by an older version'), NAME);
    expect((await w.boot().journals.open(FERRET)).kind).toBe('torn');
    // while this one is alive and meets it at its next step
    await expect(journal.commit([said('b')], placed(20))).rejects.toBeInstanceOf(RunTornError);
    await expect(journal.commit([said('c')], placed(30))).rejects.toBeInstanceOf(RunTornError);
    // a short write: the last bytes of the file are missing
    const cut = world();
    const other = (await cut.boot().journals.create(run0, [])) as Exclude<
      Awaited<ReturnType<StateRunJournals['create']>>,
      'unavailable'
    >;
    await other.commit([said('a')], placed(10));
    await other.settled();
    cut.folder.plant(ACP_TRANSCRIPTS, cut.raw().slice(0, -9), NAME);
    expect((await cut.boot().journals.open(FERRET)).kind).toBe('torn');
  });

  test('U a step that was cut short in the middle of its append reads as torn too (neither the old length nor the new)', async () => {
    const w = world();
    const first = w.boot();
    const journal = (await first.journals.create(run0, [])) as Exclude<
      Awaited<ReturnType<StateRunJournals['create']>>,
      'unavailable'
    >;
    await journal.commit([said('a')], placed(10));
    // the intent of the next step is on disk, and only a part of its bytes
    w.faults.killAt = w.faults.count + 2;
    await journal.commit([said('b')], placed(20)).catch(() => undefined);
    w.faults.killAt = undefined;
    w.folder.plant(ACP_TRANSCRIPTS, `${w.raw()}{"format":1,"v":1,"at":"2026`, NAME);
    expect((await w.boot().journals.open(FERRET)).kind).toBe('torn');
  });

  test('U the disk is full: the step does not resolve, the chat says why, and when space comes it is in once', async () => {
    const w = world();
    const booted = w.boot();
    const journal = (await booted.journals.create(run0, [])) as Exclude<
      Awaited<ReturnType<StateRunJournals['create']>>,
      'unavailable'
    >;
    w.faults.full = 1_000_000;
    let resolved = false;
    const step = journal.commit([said('only once')], placed(10)).then(() => {
      resolved = true;
    });
    await until(() => booted.transcripts.failing(NAME) === 'ENOSPC');
    expect(resolved).toBe(false);
    expect(journal.run.place).toBe(0);
    w.faults.full = 0;
    await step;
    expect(booted.transcripts.failing(NAME)).toBeUndefined();
    expect(await w.texts()).toEqual(['only once']);
    expect(journal.run.place).toBe(10);
  });

  test('U the run file refused by the disk is tried again, and the failing reason is said by the transcripts', async () => {
    const w = world();
    const booted = w.boot();
    const journal = (await booted.journals.create(run0, [])) as Exclude<
      Awaited<ReturnType<StateRunJournals['create']>>,
      'unavailable'
    >;
    w.faults.runFile = 1_000_000;
    const step = journal.commit([said('x')], placed(5));
    await until(() => booted.transcripts.failing(NAME) === 'EIO');
    w.faults.runFile = 0;
    await step;
    expect(booted.transcripts.failing(NAME)).toBeUndefined();
    expect(await w.texts()).toEqual(['x']);
  });

  test('U the masker not usable: nothing is written and nothing is committed until it is', async () => {
    const w = world();
    const booted = w.boot();
    const journal = (await booted.journals.create(run0, [])) as Exclude<
      Awaited<ReturnType<StateRunJournals['create']>>,
      'unavailable'
    >;
    w.faults.masker = 1_000_000;
    const before = w.faults.count;
    const step = journal.commit([said(`here is ${VAULT_VALUE}`)], placed(5));
    await until(() => w.faults.masker < 1_000_000 - 2);
    expect(booted.transcripts.failing(NAME)).toBe('masks unavailable');
    expect(w.faults.count).toBe(before);
    expect(w.raw()).toBe('');
    w.faults.masker = 0;
    await step;
    expect(await w.texts()).toEqual(['here is [x]']);
  });

  test('U a record the file refuses is said as a gap in its place, not tried for ever', async () => {
    const w = world();
    const journal = (await w.boot().journals.create(run0, [])) as Exclude<
      Awaited<ReturnType<StateRunJournals['create']>>,
      'unavailable'
    >;
    const bad = { v: 1, at: AT, kind: 'gap', missing: -5, bytes: 0, seq: 3 } as AcpRecord;
    await journal.commit([said('a'), bad, said('b')], placed(5));
    const records = (await w.base.records(ACP_TRANSCRIPTS, NAME)).records as AcpRecord[];
    expect(records.map(record => record.kind)).toEqual(['assistant', 'gap', 'assistant']);
    expect(records[1]).toMatchObject({ kind: 'gap', missing: 1, seq: 3 });
  });

  test('U a long message is cut into records before its bytes are counted, and the seq of a whole one is kept', async () => {
    const w = world();
    const journal = (await w.boot().journals.create(run0, [])) as Exclude<
      Awaited<ReturnType<StateRunJournals['create']>>,
      'unavailable'
    >;
    await journal.commit(
      [said('é'.repeat(300_000), { seq: 4 }), { v: 1, at: AT, kind: 'user', text: 'hi' } as AcpRecord],
      placed(9),
    );
    const records = (await w.base.records(ACP_TRANSCRIPTS, NAME)).records as AcpRecord[];
    expect(records.map(record => record.kind)).toEqual(['assistant', 'assistant', 'user']);
    await journal.settled();
    const opened = await w.boot().journals.open(FERRET);
    expect(opened.kind).toBe('open');
    expect(await w.boot().transcripts.highSeq(NAME)).toBe(4);
  });

  test('U an append of the transcripts for a journaled name goes through the journal: the next join is not torn', async () => {
    const w = world();
    const booted = w.boot();
    const journal = (await booted.journals.create(run0, [])) as Exclude<
      Awaited<ReturnType<StateRunJournals['create']>>,
      'unavailable'
    >;
    await booted.transcripts.append(NAME, [said('a gap or a prompt the runner wrote itself')]);
    expect(await w.texts()).toEqual(['a gap or a prompt the runner wrote itself']);
    void journal;
    const opened = await w.boot().journals.open(FERRET);
    expect(opened.kind).toBe('open');
  });

  test('U after end, forget or a new create the old journal takes no more steps and the route is gone', async () => {
    const w = world();
    const booted = w.boot();
    const first = (await booted.journals.create(run0, [])) as Exclude<
      Awaited<ReturnType<StateRunJournals['create']>>,
      'unavailable'
    >;
    const second = (await booted.journals.create({ ...run0, life: 2 }, [])) as Exclude<
      Awaited<ReturnType<StateRunJournals['create']>>,
      'unavailable'
    >;
    await expect(first.commit([said('late')], placed(1))).rejects.toThrow('the run is over');
    await second.commit([said('b')], placed(2));
    await second.end();
    await expect(second.commit([said('late')], placed(3))).rejects.toThrow('the run is over');
    expect((await w.boot().journals.open(FERRET)).kind).toBe('none');
    expect(w.sealed.map.size).toBe(0);
    await booted.transcripts.append(NAME, [said('now plain')]);
    expect(await w.texts()).toEqual(['b', 'now plain']);
    const third = (await booted.journals.create(run0, [VALUE])) as Exclude<
      Awaited<ReturnType<StateRunJournals['create']>>,
      'unavailable'
    >;
    void third;
    await booted.journals.forget(FERRET);
    expect(w.sealed.map.size).toBe(0);
    expect((await w.boot().journals.open(FERRET)).kind).toBe('none');
  });

  test('U a stopping daemon takes no more steps', async () => {
    const w = world();
    const booted = w.boot();
    const journal = (await booted.journals.create(run0, [])) as Exclude<
      Awaited<ReturnType<StateRunJournals['create']>>,
      'unavailable'
    >;
    booted.transcripts.stop();
    await expect(journal.commit([said('late')], placed(1))).rejects.toThrow('the run is over');
  });

  test('U ending a run that waits for a disk lets the waiting step go with an error', async () => {
    const w = world();
    const journal = (await w.boot().journals.create(run0, [])) as Exclude<
      Awaited<ReturnType<StateRunJournals['create']>>,
      'unavailable'
    >;
    w.faults.full = 1_000_000;
    const step = journal.commit([said('a')], placed(1));
    await until(() => w.faults.full < 1_000_000);
    await journal.end();
    await expect(step).rejects.toThrow('the run is over');
  });
});

describe('what the run keeps of the MCP values is sealed, and masks to the end of the run', () => {
  test('U a value in an answer nobody has read is masked in the chat file, in both forms; no file of the home holds it', async () => {
    const w = world();
    const booted = w.boot();
    const journal = (await booted.journals.create(run0, [
      VALUE,
      ESCAPED_VALUE,
      JSON.stringify(ESCAPED_VALUE).slice(1, -1),
    ])) as Exclude<Awaited<ReturnType<StateRunJournals['create']>>, 'unavailable'>;
    await journal.commit(
      [
        said(`the key is ${VALUE} and ${ESCAPED_VALUE} and ${VAULT_VALUE}`),
        { v: 1, at: AT, kind: 'tool-update', id: 'opaque-id', output: `out ${VALUE}` },
      ],
      placed(3),
    );
    await journal.settled();
    const everything = [
      ...w.folder.files.values(),
      ...[...w.folder.bytes.values()].map(bytes => new TextDecoder().decode(bytes)),
    ].join('\n');
    for (const value of [VALUE, ESCAPED_VALUE, VAULT_VALUE]) expect(everything.includes(value)).toBe(false);
    expect(w.raw()).toContain('[redacted]');
    expect(w.raw()).toContain('opaque-id');
    expect(w.sealed.map.get(FERRET)).toContain(VALUE);
  });

  test('U a value renewed while away is masked with the old one to the end, and comes back at the next join', async () => {
    const w = world();
    const first = w.boot();
    const created = (await first.journals.create(run0, [VALUE])) as Exclude<
      Awaited<ReturnType<StateRunJournals['create']>>,
      'unavailable'
    >;
    await created.settled();
    const opened = await w.boot().journals.open(FERRET);
    if (opened.kind !== 'open') throw new Error('not open');
    expect(opened.secrets).toEqual([VALUE]);
    expect(await opened.journal.addSecrets([RENEWED])).toBe(true);
    await opened.journal.commit([said(`old ${VALUE} new ${RENEWED}`)], placed(4));
    expect(w.raw().includes(VALUE)).toBe(false);
    expect(w.raw().includes(RENEWED)).toBe(false);
    const again = await w.boot().journals.open(FERRET);
    if (again.kind !== 'open') throw new Error('not open');
    expect([...again.secrets].sort()).toEqual([RENEWED, VALUE].sort());
  });

  test('U a value renewed when the entry is gone is still masked, and says it could not be sealed', async () => {
    const w = world();
    const journal = (await w.boot().journals.create(run0, [VALUE])) as Exclude<
      Awaited<ReturnType<StateRunJournals['create']>>,
      'unavailable'
    >;
    w.sealed.map.delete(FERRET);
    expect(await journal.addSecrets([RENEWED])).toBe(false);
    await journal.commit([said(`new ${RENEWED}`)], placed(1));
    expect(w.raw().includes(RENEWED)).toBe(false);
  });

  test('U the Vault closed at the join, or an entry gone or unreadable: closed, not one byte read', async () => {
    const w = world();
    const created = (await w.boot().journals.create(run0, [VALUE])) as Exclude<
      Awaited<ReturnType<StateRunJournals['create']>>,
      'unavailable'
    >;
    await created.settled();
    w.vault.closed = true;
    expect((await w.boot().journals.open(FERRET)).kind).toBe('closed');
    w.vault.closed = false;
    expect((await w.boot().journals.open(FERRET)).kind).toBe('open');
    w.sealed.control.closed = true;
    expect((await w.boot().journals.open(FERRET)).kind).toBe('closed');
    w.sealed.control.closed = false;
    w.sealed.map.set(FERRET, 'not json');
    expect((await w.boot().journals.open(FERRET)).kind).toBe('closed');
    w.sealed.map.set(FERRET, '[1, 2]');
    expect((await w.boot().journals.open(FERRET)).kind).toBe('closed');
    w.sealed.map.delete(FERRET);
    expect((await w.boot().journals.open(FERRET)).kind).toBe('closed');
  });

  test('U a run that ended while no daemon was there leaves no sealed value after a boot: the sweep takes the orphan', async () => {
    const w = world();
    const booted = w.boot();
    await booted.journals.create(run0, [VALUE]);
    w.sealed.map.set('orphan-ferret', '["left by a crash"]');
    expect(await booted.journals.list()).toEqual([FERRET]);
    expect([...w.sealed.map.keys()]).toEqual([FERRET]);
    // a closed Vault cannot be swept, and says nothing wrong
    w.sealed.control.closed = true;
    expect(await booted.journals.list()).toEqual([FERRET]);
    w.sealed.control.closed = false;
    // forgetting with the Vault closed leaves the entry for the sweep
    w.sealed.control.closed = true;
    await booted.journals.forget(FERRET);
    w.sealed.control.closed = false;
    expect(await booted.journals.list()).toEqual([]);
    expect(w.sealed.map.size).toBe(0);
  });

  test('U no run when the values cannot be sealed, or the run file cannot be written; nothing is left behind', async () => {
    const w = world();
    w.sealed.control.closed = true;
    expect(await w.boot().journals.create(run0, [VALUE])).toBe('unavailable');
    w.sealed.control.closed = false;
    w.faults.killAt = 1;
    expect(await w.boot().journals.create(run0, [VALUE])).toBe('unavailable');
    w.faults.killAt = undefined;
    expect(w.sealed.map.size).toBe(0);
    expect((await w.boot().journals.open(FERRET)).kind).toBe('none');
  });
});

describe('a run is read back as it was, or it is said that it cannot be', () => {
  test('U a damaged run file reads as unreadable; a missing one as none', async () => {
    const w = world();
    expect((await w.boot().journals.open(FERRET)).kind).toBe('none');
    w.folder.plant(ACP_RUNS, '{"format":1,"run":', FERRET);
    expect((await w.boot().journals.open(FERRET)).kind).toBe('unreadable');
    w.folder.plant(ACP_RUNS, '{"format":2}', FERRET);
    expect((await w.boot().journals.open(FERRET)).kind).toBe('unreadable');
  });

  test('U the open questions and the waiting prompts come back as they were', async () => {
    const ask: SavedAsk = {
      request: {
        rpcId: 7,
        requestId: '0123456789abcdef',
        toolKey: 'a'.repeat(32),
        toolTitle: 'run a thing',
        choices: [
          { kind: 'option', optionId: 'allow', label: 'Allow', mapped: 'allow' },
          { kind: 'cancel', label: 'Deny', mapped: 'deny' },
        ],
        view: { id: '0123456789abcdef', question: 'Allow?' },
        denyOnly: false,
      },
      forExtension: false,
      answering: true,
    };
    const w = world();
    const journal = (await w.boot().journals.create(run0, [])) as Exclude<
      Awaited<ReturnType<StateRunJournals['create']>>,
      'unavailable'
    >;
    await journal.commit([], run => ({
      ...run,
      asks: [ask],
      queue: ['next prompt'],
      prompt: { id: 1_000_001, at: AT, bytes: 11, sent: true, heard: true },
    }));
    await journal.settled();
    const opened = await w.boot().journals.open(FERRET);
    if (opened.kind !== 'open') throw new Error('not open');
    expect(opened.journal.run.asks).toEqual([ask]);
    expect(opened.journal.run.queue).toEqual(['next prompt']);
    expect(opened.journal.run.prompt?.sent).toBe(true);
    expect(opened.journal.run.prompt?.heard).toBe(true);
  });
});

describe('a run that does not fit its stored form never hangs the agent', () => {
  const ask = (label: string): SavedAsk => ({
    request: {
      rpcId: 1,
      requestId: '0123456789abcdef',
      toolKey: 'b'.repeat(32),
      toolTitle: 't',
      choices: [{ kind: 'option', optionId: 'o', label, mapped: 'allow' }],
      view: {},
      denyOnly: false,
    },
    forExtension: false,
    answering: false,
  });
  const quickly = async (promise: Promise<unknown>): Promise<unknown> =>
    await Promise.race([
      promise.then(
        () => 'resolved',
        error => error,
      ),
      new Promise(resolve => setTimeout(() => resolve('waiting'), 100)),
    ]);

  test('U a label of 500 letters, a queue of 5 MB: commit rejects at once, a session id of 400 letters fits and one of 600 does not', async () => {
    const w = world();
    const journal = (await w.boot().journals.create({ ...run0, sessionId: 's'.repeat(400) }, [])) as Exclude<
      Awaited<ReturnType<StateRunJournals['create']>>,
      'unavailable'
    >;
    expect(
      await quickly(journal.commit([said('a')], run => ({ ...run, asks: [ask('l'.repeat(500))] }))),
    ).toBeInstanceOf(RunDoesNotFitError);
    const queue = Array.from({ length: 5 }, () => 'q'.repeat(1024 * 1024));
    expect(await quickly(journal.commit([said('b')], run => ({ ...run, queue })))).toBeInstanceOf(RunDoesNotFitError);
    // nothing was written for either
    expect(await w.texts()).toEqual([]);
    expect(await quickly(journal.commit([said('c')], placed(3)))).toBe('resolved');
    expect(await w.boot().journals.create({ ...run0, sessionId: 's'.repeat(600) }, [])).toBe('unavailable');
    expect(await w.boot().journals.create({ ...run0, life: 0 }, [])).toBe('unavailable');
  });
});

describe('a journal that was replaced writes nothing, and a sweep takes nothing that is in use', () => {
  type Made = Exclude<Awaited<ReturnType<StateRunJournals['create']>>, 'unavailable'>;
  const NEW = { ...run0, life: 2, handle: 'handle-2', pid: 9999 };

  test("U a step held at the masker, then a new create, then let go: the run file and the values are the new run's", async () => {
    const w = world();
    const booted = w.boot();
    const old = (await booted.journals.create(run0, [VALUE])) as Made;
    w.faults.masker = 1_000_000;
    const step = old.commit([said('old step')], placed(50));
    await until(() => booted.transcripts.failing(NAME) === 'masks unavailable');
    const second = booted.journals.create(NEW, [RENEWED]);
    w.faults.masker = 0;
    await expect(step).rejects.toThrow('the run is over');
    expect(await second).not.toBe('unavailable');
    const opened = await w.boot().journals.open(FERRET);
    if (opened.kind !== 'open') throw new Error('not open');
    expect(opened.journal.run.handle).toBe('handle-2');
    expect(opened.secrets).toEqual([RENEWED]);
    expect(await w.texts()).toEqual([]);
  });

  test('U a step in the middle of its run file write when a new create comes writes no bytes after it, and the new run stands', async () => {
    const w = world();
    const booted = w.boot();
    const old = (await booted.journals.create(run0, [VALUE])) as Made;
    let release: () => void = () => undefined;
    w.faults.hold = new Promise<void>(resolve => {
      release = resolve;
    });
    const step = old.commit([said('old step')], placed(50));
    await until(() => w.faults.holding);
    const second = booted.journals.create(NEW, [RENEWED]);
    release();
    await expect(step).rejects.toThrow('the run is over');
    expect(await second).not.toBe('unavailable');
    expect(await w.texts()).toEqual([]);
    const opened = await w.boot().journals.open(FERRET);
    if (opened.kind !== 'open') throw new Error('not open');
    expect(opened.journal.run.life).toBe(2);
  });

  test('U end of a journal that was replaced takes away nothing of the new run', async () => {
    const w = world();
    const booted = w.boot();
    const old = (await booted.journals.create(run0, [VALUE])) as Made;
    const second = (await booted.journals.create(NEW, [RENEWED])) as Made;
    await old.end();
    await old.settled();
    const opened = await w.boot().journals.open(FERRET);
    if (opened.kind !== 'open') throw new Error('not open');
    expect(opened.journal.run.life).toBe(2);
    await second.commit([said('still routed')], placed(1));
    await booted.transcripts.append(NAME, [said('also routed')]);
    expect(await w.texts()).toEqual(['still routed', 'also routed']);
  });

  test('U the old run file is gone before the new values are sealed: a cut right after keep never leaves the old run with new values', async () => {
    const w = world();
    const booted = w.boot();
    await booted.journals.create(run0, [VALUE]);
    const seen: (string | undefined)[] = [];
    w.sealed.control.onPut = () => seen.push(w.folder.raw(ACP_RUNS, FERRET));
    await booted.journals.create(NEW, [RENEWED]);
    expect(seen).toEqual([undefined]);
  });

  test('U a folder of runs that cannot be listed sweeps nothing and is not "no runs"', async () => {
    const w = world();
    const booted = w.boot();
    await booted.journals.create(run0, [VALUE]);
    w.faults.list = true;
    await expect(booted.journals.list()).rejects.toThrow('cannot be read');
    expect(w.sealed.map.has(FERRET)).toBe(true);
    w.faults.list = false;
    expect(await booted.journals.list()).toEqual([FERRET]);
  });

  test('U a run being made keeps its values through a sweep that runs while its run file is not there yet', async () => {
    const w = world();
    const booted = w.boot();
    let release: () => void = () => undefined;
    w.sealed.control.hold = new Promise<void>(resolve => {
      release = resolve;
    });
    const making = booted.journals.create(run0, [VALUE]);
    await until(() => w.sealed.map.has(FERRET));
    expect(await booted.journals.list()).toEqual([]);
    expect(w.sealed.map.has(FERRET)).toBe(true);
    release();
    expect(await making).not.toBe('unavailable');
    expect((await w.boot().journals.open(FERRET)).kind).toBe('open');
  });

  test('U renewed values added at the same time are all kept and all masked', async () => {
    const w = world();
    const journal = (await w.boot().journals.create(run0, [VALUE])) as Made;
    const results = await Promise.all([
      journal.addSecrets(['first-added-value']),
      journal.addSecrets(['second-added-value']),
    ]);
    expect(results).toEqual([true, true]);
    expect(JSON.parse(w.sealed.map.get(FERRET) as string).sort()).toEqual(
      [VALUE, 'first-added-value', 'second-added-value'].sort(),
    );
    await journal.end();
    expect(await journal.addSecrets(['after the end'])).toBe(false);
  });

  test("U a sealing of the old journal held between its read and its write does not land over the new run's values", async () => {
    const w = world();
    const booted = w.boot();
    const old = (await booted.journals.create(run0, [VALUE])) as Made;
    let release: () => void = () => undefined;
    w.sealed.control.holdGet = new Promise<void>(resolve => {
      release = resolve;
    });
    const adding = old.addSecrets(['old-added-value']);
    await until(() => w.sealed.control.getting);
    const second = booted.journals.create(NEW, [RENEWED]);
    release();
    await adding;
    expect(await second).not.toBe('unavailable');
    expect(JSON.parse(w.sealed.map.get(FERRET) as string)).toEqual([RENEWED]);
  });

  test('U an end or a forget that began before a create is over before the create starts, so it cannot take the new run', async () => {
    const w = world();
    const booted = w.boot();
    const old = (await booted.journals.create(run0, [VALUE])) as Made;
    const [, made] = await Promise.all([old.end(), booted.journals.create(NEW, [RENEWED])]);
    expect(made).not.toBe('unavailable');
    const opened = await w.boot().journals.open(FERRET);
    if (opened.kind !== 'open') throw new Error('not open');
    expect(opened.journal.run.life).toBe(2);
    const [, again] = await Promise.all([booted.journals.forget(FERRET), booted.journals.create(run0, [VALUE])]);
    expect(again).not.toBe('unavailable');
    const last = await w.boot().journals.open(FERRET);
    if (last.kind !== 'open') throw new Error('not open');
    expect(last.journal.run.life).toBe(1);
  });

  test('U the chat file cannot be measured at the start of a step: the step waits and is in once it can', async () => {
    const w = world();
    const journal = (await w.boot().journals.create(run0, [])) as Made;
    w.faults.measure = 2;
    await journal.commit([said('x')], placed(3));
    expect(w.faults.measure).toBe(0);
    expect(await w.texts()).toEqual(['x']);
  });

  test('U a step the crash left that cannot be settled at the join reads as closed: nothing is read', async () => {
    const w = world();
    const first = w.boot();
    const journal = (await first.journals.create(run0, [])) as Made;
    await journal.commit([said('a')], placed(10));
    w.faults.killAt = w.faults.count + 2;
    await journal.commit([said('b')], placed(20)).catch(() => undefined);
    w.faults.killAt = undefined;
    w.faults.runFile = 1;
    expect((await w.boot().journals.open(FERRET)).kind).toBe('closed');
    expect((await w.boot().journals.open(FERRET)).kind).toBe('open');
  });

  test('U a run file that cannot be removed leaves the old run as it was, and no new one', async () => {
    const w = world();
    const booted = w.boot();
    await booted.journals.create(run0, [VALUE]);
    const failing = {
      ...w.state,
      remove: async () => {
        throw new Error('no');
      },
    } as unknown as StatePort;
    const other = new StateRunJournals({
      state: failing,
      transcripts: booted.transcripts,
      secrets: new RunSecrets(w.sealed.handle),
      redaction: { read: async fn => await fn({ text: (t: string) => t } as never) },
      clock: realClock,
    });
    expect(await other.create(NEW, [RENEWED])).toBe('unavailable');
    expect(w.sealed.map.get(FERRET)).toBe(JSON.stringify([VALUE]));
  });
});
