import { expect, test } from 'bun:test';
import mailboxDaemon from '@ferretry/core-mailbox/daemon';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import type {
  FerretHarness,
  FerretId,
  FerretReading,
  FerretTailView,
  RunnerDelivery,
  TailSendAccess,
  TranscriptEntry,
} from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { LedgerRecord } from '@ferretry/core-mailbox/contract';
import type { StatePort } from '@ferretry/kernel/contract';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import type { Instant } from '@ferretry/std';
import { ok } from '@ferretry/std';
import { AttemptsFile } from '../../../../../core/mailbox/contract/attempts.state.ts';
import { CONVERSATION_STATE, ConversationPort } from '../../../contract/index.ts';
import conversationDaemon from '../../../daemon/index.ts';
import { StateSendLedger } from '../../../daemon/delivery/adapters/index.ts';
import { parseSessionId } from '../../../daemon/seams/ferret-id.ts';
import { memoryStatePort } from '../../support/state.ts';
import { wardenStandIn } from '../../support/warden-plugin.ts';

/**
 * EVERY SEND GOES THE PANE'S WAY, and the attempt ledger is opened by no send: the two real halves booted together over a ferret the
 * Tail host COULD carry (its window is followed, the link is up, the process is known, the pane is ready), so only the switch in the
 * Mailbox decides. The ledger's file is the one its own manifest declares: with it undeclared the clean-up below fails on its first call.
 */
const HERE = ferretId('here');
const AWAY = ferretId('away');
const START = '2026-12-28T09:00:00.000Z' as Instant;

const settle = async (): Promise<void> => {
  for (let round = 0; round < 25; round += 1) await Bun.sleep(0);
};

class CarriedFerrets extends FakeFerrets {
  readonly typed: string[] = [];
  readonly #talks = new Map<string, TranscriptEntry[]>();
  /** One ferret's own talk, begun already: an empty one proves nothing, so a send missing from it would only be "not sure". */
  talkOf(ferret: string): TranscriptEntry[] {
    const known: TranscriptEntry[] = this.#talks.get(ferret) ?? [
      { id: 'a-0', role: 'assistant', text: 'ready', at: '2026-12-28T08:00:00.000Z' as Instant },
    ];
    this.#talks.set(ferret, known);
    return known;
  }
  #reader(ferret: string): FerretReading['transcript'] {
    return {
      read: async () => this.talkOf(ferret),
      follow: () => {
        throw new Error('unused');
      },
      find: async () => undefined,
    } as unknown as FerretReading['transcript'];
  }
  readonly gone = new Set<string>();
  readonly unknown = new Set<string>();

  readonly tailView = (): FerretTailView => ({ all: () => [], subscribe: () => () => {} });
  readonly tailSend = (): TailSendAccess =>
    ({
      up: () => true,
      onDrained: () => () => {},
      onSettled: () => () => {},
      onProof: () => () => {},
      send: async () => {
        throw new Error('nothing may be handed to the Tail host');
      },
    }) as unknown as TailSendAccess;
  readonly purgeDone = async (ferret: FerretId): Promise<boolean | undefined> =>
    this.unknown.has(ferret) ? undefined : this.gone.has(ferret);

  /** The door that only reads: it hands out the talk and brings no archived ferret back. */
  override async reading(ferret: FerretId): Promise<FerretReading | undefined> {
    const known = await this.get(ferret);
    return known === undefined
      ? undefined
      : { transcript: this.#reader(ferret), transcriptBytes: async () => undefined };
  }

  override async harness(ferret: FerretId): Promise<FerretHarness | undefined> {
    if ((await this.get(ferret)) === undefined) return undefined;
    // The real door: opening an archived ferret brings it back to the live list.
    await super.harness(ferret);
    return {
      processIdentity: async () => 'invented-process',
      deliver: async (delivery: RunnerDelivery) => {
        this.typed.push(delivery.text);
        this.talkOf(ferret).push({ id: `u-${this.typed.length}`, role: 'user', text: delivery.text, at: START });
        return ok('turn-started' as const);
      },
      queue: async (text: string) => {
        this.typed.push(text);
        return ok('held' as const);
      },
      interrupt: async () => ok({ pressed: true, working: false }),
      observe: async () => ok({ alive: true, dead: false, promptReady: true, activeWork: false }),
      heldAt: async () => ok(undefined),
      submitComposer: async () => ok('submitted' as const),
      transcript: this.#reader(ferret),
    } as unknown as FerretHarness;
  }
}

async function booted(state: StatePort = memoryStatePort(CONVERSATION_STATE), start: Instant = START) {
  const ferrets = new CarriedFerrets();
  ferrets.add({ id: HERE, state: 'idle' });
  ferrets.add({ id: AWAY, state: 'idle', machine: 'invented-other-computer' });
  const clock = fixedClock(start);
  /** Every use of the attempt ledger's file, by the port's own word for it. */
  const opened: string[] = [];
  let made: Promise<{ readonly hooks?: object | undefined }> | undefined;
  const mailbox = {
    ...mailboxDaemon,
    build: (ctx: Parameters<NonNullable<typeof mailboxDaemon.build>>[0]) => {
      const build = mailboxDaemon.build;
      if (build === undefined) throw new Error('the mailbox daemon half has no build');
      const watched = new Proxy(ctx.kernel.state, {
        get: (target, word, receiver) => {
          const value = Reflect.get(target, word, receiver) as unknown;
          if (typeof value !== 'function') return value;
          return (...args: unknown[]) => {
            if ((args[0] as { readonly name?: string } | undefined)?.name === AttemptsFile.name)
              opened.push(String(word));
            return Reflect.apply(value, target, args) as unknown;
          };
        },
      });
      const half = build({ ...ctx, kernel: { ...ctx.kernel, state: watched } });
      made = Promise.resolve(half);
      return half;
    },
  } as typeof mailboxDaemon;
  const conversation = {
    ...conversationDaemon,
    build: (ctx: Parameters<NonNullable<typeof conversationDaemon.build>>[0]) => {
      const build = conversationDaemon.build;
      if (build === undefined) throw new Error('the conversation daemon half has no build');
      return build({ ...ctx, kernel: { ...ctx.kernel, state } });
    },
  } as typeof conversationDaemon;
  const host = await testHost({
    plugins: [mailbox, conversation, wardenStandIn],
    fakes: { ferrets, asks: new StubAsksV2() },
    clock,
  });
  await settle();
  opened.length = 0;
  const advance = async (seconds: number): Promise<void> => {
    for (let spent = 0; spent < seconds; spent += 1) {
      await clock.advance(1_000);
      await settle();
    }
  };
  /** What Ferrets says to the Mailbox when a ferret's state or place changes. */
  const changed = async (payload: object): Promise<void> => {
    const taker = ((await made)?.hooks as Record<string, (payload: object) => void> | undefined)?.['ferret.changed'];
    if (taker === undefined) throw new Error('the Mailbox takes no ferret.changed');
    taker(payload);
    await settle();
  };
  return { host, ferrets, opened, advance, changed, state, api: () => host.provided(ConversationPort) };
}

const timesTyped = (ferrets: CarriedFerrets, words: string): number =>
  ferrets.typed.filter(text => text.includes(words)).length;

test('ten sends, two of them at once and one said twice, are each typed once, and none opens the attempt ledger', async () => {
  const w = await booted();
  const send = async (n: number) =>
    await w.api().send(HERE, { kind: 'owner' }, { message: `word-${n}.`, sendId: `send-${n}` });
  for (let n = 1; n <= 8; n += 1) expect((await send(n)).ok).toBe(true);
  await Promise.all([send(9), send(10), send(10)]);
  await w.advance(5);
  for (let n = 1; n <= 10; n += 1) expect([n, timesTyped(w.ferrets, `word-${n}.`)]).toEqual([n, 1]);
  expect(w.opened).toEqual([]);
  await w.host.stop();
});

test('a ferret on a linked computer is refused in words, and nothing is kept or left in a queue for it', async () => {
  const w = await booted();
  const sent = await w.api().send(AWAY, { kind: 'owner' }, { message: 'hello there', sendId: 'to-away' });
  expect(JSON.stringify(sent)).toContain('this ferret runs on another computer');
  await w.advance(5);
  expect(w.ferrets.typed).toEqual([]);
  expect((await w.api().queue(AWAY)).messages).toEqual([]);
  expect(await new StateSendLedger(w.state, { now: () => START }).list(parseSessionId('away'))).toEqual([]);
  await w.host.stop();
});

/** What the new way leaves when it cannot open its ledger: the send it took, and the next one, waiting behind it. */
async function leftovers(): Promise<StatePort> {
  const state = memoryStatePort(CONVERSATION_STATE);
  const ledger = new StateSendLedger(state, { now: () => START });
  const row = (sendId: string, words: string) => ({
    sendId,
    message: words,
    matchText: words,
    acceptedAt: START,
    acceptedTurn: 1,
    fate: 'accepted' as const,
    path: 'native-inline' as const,
  });
  await ledger.accept(parseSessionId('here'), { ...row('left-over', 'left over words'), owner: 'tail' });
  await ledger.accept(parseSessionId('here'), {
    ...row('behind-it', 'words behind them'),
    owner: 'mailbox',
    untyped: true,
  });
  return state;
}

test('left over for over a day, neither is typed: both are said as not delivered and can be sent again', async () => {
  const state = await leftovers();
  const w = await booted(state, '2026-12-30T09:00:00.000Z' as Instant);
  await w.advance(400);
  expect(w.ferrets.typed).toEqual([]);
  const rows = await new StateSendLedger(state, { now: () => START }).list(parseSessionId('here'));
  expect(rows.map(row => [row.sendId, row.fate, row.unaccountedReason, row.retryable])).toEqual([
    ['left-over', 'timed_out', 'not_delivered', true],
    ['behind-it', 'timed_out', 'not_delivered', true],
  ]);
  await w.host.stop();
});

test('a send an older release had given to the Tail host, and the one behind it, arrive once within the day', async () => {
  const w = await booted(await leftovers());
  await w.advance(400);
  expect(timesTyped(w.ferrets, 'left over words')).toBe(1);
  expect(timesTyped(w.ferrets, 'words behind them')).toBe(1);
  expect(w.opened).toEqual([]);
  await w.host.stop();
});

/** Sends a stopped ferret can still have open when it is archived, and what each must read once the looks are over. */
const WATCHED: readonly {
  readonly what: string;
  readonly row: Partial<LedgerRecord>;
  readonly said?: string;
  readonly ends: readonly unknown[];
}[] = [
  {
    what: 'typed, and never proved',
    row: { fate: 'unaccounted', unaccountedReason: 'timeout' },
    ends: ['unaccounted', 'timeout', undefined],
  },
  {
    what: 'typed, never proved, and in the talk after all',
    row: { fate: 'unaccounted', unaccountedReason: 'timeout' },
    said: 'words before the end',
    ends: ['delivered', undefined, undefined],
  },
  { what: 'typed, and still open', row: { fate: 'accepted' }, ends: ['unaccounted', 'ferret_ended', undefined] },
  {
    what: 'not delivered, and its sender not told yet',
    row: {
      fate: 'timed_out',
      unaccountedReason: 'not_delivered',
      senderKind: 'agent',
      from: 'asker',
      noticesOwed: [{ from: 'asker', sendId: 'before-the-end' }],
    },
    ends: ['timed_out', 'not_delivered', undefined],
  },
];

for (const { what, row, said, ends } of WATCHED)
  test(`an archived ferret stays archived through every look at a message ${what}`, async () => {
    const state = memoryStatePort(CONVERSATION_STATE);
    const ledger = new StateSendLedger(state, { now: () => START });
    const w = await booted(state);
    w.ferrets.add({ id: ferretId('asker'), state: 'idle' });
    w.ferrets.setState(HERE, 'stopped');
    w.ferrets.archive(HERE);
    await ledger.accept(parseSessionId('here'), {
      sendId: 'before-the-end',
      message: 'words before the end',
      matchText: 'words before the end',
      acceptedAt: START,
      acceptedTurn: 1,
      fate: 'accepted',
      path: 'native-inline',
      ...row,
    } as LedgerRecord);
    if (said !== undefined) w.ferrets.talkOf(HERE).push({ id: 'u-late', role: 'user', text: said, at: START });
    // The archive says it, somebody reads where the message is, and the clock's own looks go on for ten minutes.
    await w.changed({ ferret: HERE, state: 'stopped', change: 'archived' });
    for (let look = 0; look < 10; look += 1) {
      await w.api().sendRecord(HERE, 'before-the-end');
      await w.advance(60);
      expect([look, w.ferrets.archivedIds()]).toEqual([look, [HERE]]);
    }
    const [after] = await ledger.list(parseSessionId('here'));
    const end: readonly unknown[] = [after?.fate, after?.unaccountedReason, after?.noticesOwed];
    expect(end).toEqual(ends);
    // Nothing is typed to the archived one; only a sender that was owed the news hears it, once.
    expect(w.ferrets.typed).toHaveLength(row.noticesOwed === undefined ? 0 : 1);
    await w.host.stop();
  });

test('the clean-up of a home with 1,000 ferrets takes the files of the surely deleted ones and no other', async () => {
  const w = await booted();
  const folder = w.host.state('mailbox');
  const names = Array.from({ length: 1_000 }, (_, at) => `old-${String(at).padStart(4, '0')}`);
  for (const name of names) folder.plant(AttemptsFile, '', name);
  // Stopped and archived ferrets are neither: their purge is answered "no", and one whose answer is not known yet is kept.
  for (const name of ['old-0003', 'old-0500', 'old-0999']) w.ferrets.gone.add(name);
  for (const name of ['old-0004', 'old-0501']) w.ferrets.unknown.add(name);
  await w.host.runJob('attempt-purge-reconcile');
  expect(names.filter(name => folder.raw(AttemptsFile, name) === undefined)).toEqual([
    'old-0003',
    'old-0500',
    'old-0999',
  ]);
  expect(w.host.logs.filter(line => line.message.includes('attempt'))).toEqual([]);
  await w.host.stop();
});
