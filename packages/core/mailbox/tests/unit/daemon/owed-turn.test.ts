import { describe, expect, test } from 'bun:test';
import { owedTurnId, owedTurnLaunch } from '@ferretry/core-ferrets/contract';
import { fixedClock } from '@ferretry/kernel/testing';
import { err, ok } from '@ferretry/std';
import {
  foldQueue,
  KeyedSerialExecutor,
  type LedgerRecord,
  parseSessionId,
  type QueueEvent,
  type SendRecord,
  type SendSettlement,
} from '../../../contract/index.ts';
import { SessionQueueService } from '../../../daemon/lib/queue/service.ts';
import { type MailboxParts, sendRoutes } from '../../../daemon/mailbox-api.ts';
import { wakeDelivery } from '../../../daemon/lib/wake.ts';
import { buildSendHalf, type SendHalfDeps } from '../../../daemon/send-half.ts';
import { answerOf } from '../../support/mount-call.ts';

/**
 * THE TURN A RELAUNCH OWES: the harness came up too slowly to be typed into, so Ferrets hands the line to the Mailbox. Here the REAL send
 * half, queue and deliverer run over an in-memory log and ledger, and over a Ferrets whose act queue is real: what takes it waits.
 */

const ID = parseSessionId('invented-ferret');
const LINE = 'Read the file /invented/turns/turn-002.md now, then carefully follow every instruction inside it.';
const PERSON = { kind: 'person' } as never;
const AGENT = { kind: 'agent' } as never;

type Pane = 'ready' | 'starting' | 'dialog';

/** What outlives a daemon: the queue's log and the send ledger. */
class Disk {
  readonly log: QueueEvent[] = [];
  readonly rows = new Map<string, LedgerRecord>();
  state(id: string): string | undefined {
    return foldQueue(this.log).find(message => message.id === id)?.state;
  }
}

function world(mode: 'auto' | 'interactive' = 'auto', disk = new Disk()) {
  const clock = fixedClock();
  const typed: string[] = [];
  const now = { state: 'working' as 'working' | 'stopped', launch: 3, pane: 'starting' as Pane };
  const act = new KeyedSerialExecutor();
  const change = (sendId: string, patch: object): LedgerRecord | undefined => {
    const row = disk.rows.get(sendId);
    if (row !== undefined) disk.rows.set(sendId, { ...row, ...patch } as LedgerRecord);
    return disk.rows.get(sendId);
  };
  const ledger = {
    list: async () => [...disk.rows.values()],
    accept: async (_id: string, row: LedgerRecord) => {
      if (disk.rows.has(row.sendId)) return { created: false, record: disk.rows.get(row.sendId) };
      disk.rows.set(row.sendId, { ...row, fate: 'accepted' } as LedgerRecord);
      return { created: true, record: disk.rows.get(row.sendId) };
    },
    settle: async (_id: string, sendId: string, patch: SendSettlement) => change(sendId, patch),
    revise: async (_id: string, sendId: string, patch: Partial<SendRecord>) => change(sendId, patch),
    withdraw: async (_id: string, sendId: string) => change(sendId, { fate: 'withdrawn' }),
  };
  const store = {
    messages: async () => foldQueue(disk.log),
    append: async (_id: string, e: QueueEvent) => void disk.log.push(e),
  };
  const queue = new SessionQueueService({ store, clock, serial: new KeyedSerialExecutor() });
  const summary = () => ({
    id: ID,
    name: 'one',
    state: now.state,
    mode,
    harness: 'claude-code',
    launchCount: now.launch,
  });
  const send = buildSendHalf({
    kernel: {
      clock,
      log: { info: () => {}, warn: () => {}, error: () => {} },
      redaction: {
        read: async (read: (scope: { text: (text: string) => string }) => unknown) =>
          await read({ text: text => text }),
      },
    },
    ferrets: {
      get: async () => summary(),
      list: async () => [summary()],
      exclusive: async (_id: string, work: () => Promise<unknown>) => await act.run(ID, work),
      resume: async () => err({ reason: 'must not revive' }),
      harness: async () => ({
        observe: async () =>
          ok({
            alive: now.state === 'working',
            dead: now.state === 'stopped',
            promptReady: now.pane === 'ready',
            activeWork: false,
            ...(now.pane === 'dialog' ? { blockingPrompt: 'Do you trust this folder?' } : {}),
          }),
        deliver: async ({ text, beforeWrite }: { text: string; beforeWrite?: () => Promise<void> }) => {
          if (now.pane !== 'ready')
            return err({ refused: 'not_ready', why: now.pane === 'dialog' ? 'dialog' : 'busy' });
          await beforeWrite?.();
          typed.push(text);
          return ok({});
        },
        queue: async () => err({ refused: 'unsupported' }),
      }),
    },
    gate: { send: true, interrupt: true },
    transformMessage: async ({ text }: { text: string }) => ok({ text }),
    boundaries: { markInterrupted: () => {} },
    evidence: { read: async () => ({ readable: true, inputs: [] }) },
    keepFrame: async () => '/invented/frame',
    stamp: async () => 'absent',
    clock,
    queue,
    queueStore: store,
    ledger,
    channel: {},
    askedQuestion: async () => undefined,
  } as unknown as SendHalfDeps);
  const door = wakeDelivery(() => ({ send }) as unknown as MailboxParts);
  const KEY = owedTurnId(ID, now.launch, 2);
  /** What a relaunch does: inside the ferret's act queue, which the typing needs too. */
  const owe = async (key = KEY): Promise<boolean | undefined> =>
    (await act.run(ID, async () => await door.owe?.(ID, { key, text: LINE }))) as boolean | undefined;
  const look = async (): Promise<void> => await send.deliverer.look(ID);
  const routes = sendRoutes({ kernel: { clock }, send, queue, ledger } as never, undefined);
  /** What the page is told of its messages: those that wait, those that were sent, and a page of them. */
  const shown = async (): Promise<string> => {
    const at = { params: { ferretId: ID } };
    return JSON.stringify([
      await answerOf(routes, 'GET', '/v1/ferrets/:ferretId/queue', at),
      await answerOf(routes, 'GET', '/v1/ferrets/:ferretId/sends', at),
      await answerOf(routes, 'GET', '/v1/ferrets/:ferretId/sends', { ...at, query: { limit: '5' } }),
    ]);
  };
  return { send, typed, now, act, disk, door, KEY, owe, look, shown };
}

describe('the turn a relaunch owes its ferret', () => {
  for (const mode of ['auto', 'interactive'] as const)
    test(`a slow start of ${mode === 'auto' ? 'a ferret' : "the owner's own chat"} gets its line as it is, once, when it is ready, and never before`, async () => {
      const w = world(mode);

      // It answers while the relaunch still holds the act queue: waiting here for the typing would hold both for ever.
      expect(await w.owe()).toBe(true);
      await w.look();
      await w.look();
      expect(w.typed).toEqual([]);
      expect(w.disk.state(w.KEY)).toBe('queued');

      w.now.pane = 'ready';
      await w.look();
      await w.look();
      await w.look();
      expect(w.typed).toEqual([LINE]);
      await w.send.stop();
    });

  test('a dialog that stands in front of it is waited out as well', async () => {
    const w = world();
    w.now.pane = 'dialog';
    await w.owe();
    await w.look();
    expect(w.typed).toEqual([]);

    w.now.pane = 'ready';
    await w.look();
    expect(w.typed).toEqual([LINE]);
    await w.send.stop();
  });

  test('the same turn owed twice is one line', async () => {
    const w = world();
    await w.owe();
    await w.owe();
    w.now.pane = 'ready';
    await w.look();
    await w.look();
    expect(w.typed).toEqual([LINE]);
    await w.send.stop();
  });

  test('a person stops it in between: nothing is typed, and nothing is left for the next start', async () => {
    const w = world();
    await w.owe();
    w.now.state = 'stopped';
    await w.look();
    expect(w.disk.state(w.KEY)).toBe('cancelled');

    w.now.state = 'working';
    w.now.launch += 1;
    w.now.pane = 'ready';
    await w.look();
    expect(w.typed).toEqual([]);
    await w.send.stop();
  });

  test('launched again with nobody looking in between: the old turn is not typed behind the new one', async () => {
    const w = world();
    await w.owe();
    await w.look();
    w.now.launch += 1;
    w.now.pane = 'ready';
    await w.look();
    expect(w.typed).toEqual([]);

    // The new launch owes its own.
    const next = owedTurnId(ID, w.now.launch, 3);
    await w.owe(next);
    await w.look();
    expect(w.typed).toEqual([LINE]);
    expect(w.disk.state(w.KEY)).toBe('cancelled');
    await w.send.stop();
  });

  test('launched again while its typing waits for the act queue: nothing is typed into the new launch', async () => {
    const w = world();
    w.now.pane = 'ready';
    let release = (): void => undefined;
    const held = w.act.run(ID, async () => await new Promise<void>(resolve => (release = resolve)));
    expect(await w.door.owe?.(ID, { key: w.KEY, text: LINE })).toBe(true);
    const looking = w.look();
    // The look found the ferret of this launch and hands the line over; the typing stands behind the one that holds the queue.
    for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
    expect(w.disk.state(w.KEY)).toBe('typing');
    w.now.launch += 1;
    release();
    await held;
    await looking;
    await w.look();

    expect(w.typed).toEqual([]);
    expect(w.disk.state(w.KEY)).not.toBe('queued');
    await w.send.stop();
  });

  test('a letter that waited already goes first, and both arrive', async () => {
    const w = world();
    await w.send
      .submit(ID, { sendId: 'letter-1', message: 'And the tests too.', origin: PERSON })
      .catch(() => undefined);
    await w.owe();
    await w.look();
    expect(w.typed).toEqual([]);

    w.now.pane = 'ready';
    for (let turn = 0; turn < 4; turn += 1) await w.look();
    expect(w.typed).toEqual(['And the tests too.', LINE]);
    await w.send.stop();
  });

  test('a program started anew in between does not lose it', async () => {
    const first = world();
    await first.owe();
    await first.look();
    await first.send.stop();

    const second = world('auto', first.disk);
    second.now.pane = 'ready';
    await second.send.deliverer.arm();
    await second.look();
    expect(second.typed).toEqual([LINE]);
    await second.send.stop();
  });

  test('a notice that waits for the next message is not put under it: the line must be read back as the pointer it is', async () => {
    const w = world();
    w.disk.rows.set('notice-1', {
      sendId: 'notice-1',
      passive: true,
      fate: 'delivered',
      message: 'An invented notice.',
      by: { kind: 'ferretry', feature: 'Warden' },
    } as unknown as LedgerRecord);
    w.now.pane = 'ready';
    await w.owe();
    await w.look();
    expect(w.typed).toEqual([LINE]);

    // It is still there for the next real message.
    await w.send.submit(ID, { sendId: 'letter-2', message: 'Go on.', origin: PERSON }).catch(() => undefined);
    await w.look();
    expect(w.typed[1]).toContain('An invented notice.');
    await w.send.stop();
  });

  test('the page never lists it, waiting or typed: it is no message, and its line holds a path', async () => {
    const w = world();
    await w.send
      .submit(ID, { sendId: 'letter-1', message: 'And the tests too.', origin: PERSON })
      .catch(() => undefined);
    await w.owe();
    await w.look();
    const waiting = await w.shown();
    w.now.pane = 'ready';
    for (let turn = 0; turn < 4; turn += 1) await w.look();
    expect(w.typed).toContain(LINE);

    for (const told of [waiting, await w.shown()]) {
      expect(told).toContain('And the tests too.');
      expect(told).not.toContain('owed-turn');
      expect(told).not.toContain('/invented/turns');
    }
    await w.send.stop();
  });

  test('a wake of the Monitor to the owner’s own chat still does not wait in the queue', async () => {
    const w = world('interactive');
    await w.send
      .submit(ID, { sendId: 'wake:invented-ferret:1', message: 'Your wait is over.', origin: AGENT, monitor: true })
      .catch(() => undefined);
    expect(w.disk.state('wake:invented-ferret:1')).toBeUndefined();
    await w.send.stop();
  });

  test('nobody took it: a Mailbox that is not there says so, and never throws at the relaunch', async () => {
    const door = wakeDelivery(() => {
      throw new Error('the Mailbox is not up');
    });
    expect(await door.owe?.(ID, { key: owedTurnId(ID, 1, 2), text: LINE })).toBe(false);
  });

  test('only its own id is read as one, and it says which launch it is for', () => {
    expect(owedTurnLaunch(owedTurnId(ID, 12, 7))).toBe(12);
    for (const other of ['wake:invented-ferret:1', 'owed-turn:', 'owed-turn:x:2:f', 'q-owed-turn:1:2:f', ''])
      expect(owedTurnLaunch(other)).toBeUndefined();
  });
});
