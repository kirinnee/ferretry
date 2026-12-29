import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { type FerretId, type FerretRecord, PERSON_ORIGIN, type RunnerDelivery } from '../../../../contract/index.ts';
import { FakeRunner, FakeRunnerFailure } from '../../../../contract/testing/index.ts';
import { StopFirst } from '../../../../daemon/lib/ferrets/stop-first.ts';
import { handFirstMessage } from '../../../../daemon/lib/ferrets/unsent-first.ts';
import { turnFileInstruction } from '../../../../daemon/lib/protocol/turn-handoff.ts';
import { IDS, turnFile, world, type World } from '../../../support/daemon/deliver-turns-world.ts';

/**
 * A ferret's FIRST message that never went out: a stop called it off, or its start failed. Its words stay as not sent until a person sends them
 * by name, once, or throws them away. Nothing types them later by itself. Fixture values only.
 */
const TASK = 'Water the garden';
const ID = IDS[0] as FerretId;
const NOT_SENT = { messageNotSent: true } as const;
const GONE = 'its first message does not wait any more: it was sent, or thrown away';

const typed = (w: World) => w.runner.deliveries.map(each => each.delivery.text);
const queued = (w: World) => w.runner.queued.map(each => each.text);
const first = (w: World) => turnFileInstruction(turnFile(w, ID, 1));
/** Resume in the app; `Send it now`; the person's own new words. */
const resume = async (w: World) => await w.service.resume(ID, undefined, { origin: PERSON_ORIGIN, leaveFirst: true });
const send = async (w: World) => await w.service.resume(ID, undefined, { origin: PERSON_ORIGIN, sendFirst: true });
const say = async (w: World, message: string) => await w.service.resume(ID, message, { origin: PERSON_ORIGIN });
const kept = async (w: World) => await w.service.firstMessageKept(ID);
const now = (w: World, state: 'idle' | 'working' | 'starting') =>
  w.registry.put({ ...(w.registry.get(ID) as FerretRecord), state });
const reason = (result: Awaited<ReturnType<typeof send>>) => (result.ok ? undefined : result.error.reason);

/** A pane that shows no prompt for the first typing: `asked` once it waits, `act` meanwhile, then the runner is as before. */
const whileItWaits = async (w: World, act: () => Promise<unknown>) => {
  const { deliver } = w.runner;
  const asked = Promise.withResolvers<void>();
  w.runner.deliver = async () => {
    asked.resolve();
    return await new Promise<never>(() => {});
  };
  const started = w.service.start({ folder: '/work', by: 'owner', prompt: TASK }, PERSON_ORIGIN);
  await asked.promise;
  w.runner.deliver = deliver;
  await act();
  return await started;
};
const stoppedFirst = async () => {
  const w = await world();
  expect((await whileItWaits(w, async () => await w.service.stop(ID, 'now'))).ok).toBe(false);
  return w;
};
const startFailed = async () => {
  const w = await world();
  w.runner.refuseStarts = 1;
  expect((await w.service.start({ folder: '/work', by: 'owner', prompt: TASK }, PERSON_ORIGIN)).ok).toBe(false);
  expect(w.registry.get(ID)?.cause?.kind).toBe('start_failed');
  return w;
};

describe('a first message that was not sent', () => {
  test('a stop does not wait for the first screen: nothing is typed, whoever started it is told so, and the words are kept as not sent', async () => {
    const w = await world();
    const started = await whileItWaits(w, async () => await w.service.stop(ID, 'now'));
    expect(reason(started)).toContain('it was stopped or restarted before its first message was typed');
    expect(w.registry.get(ID)).toMatchObject({ state: 'stopped', cause: { kind: 'stopped' } });
    expect(typed(w)).toEqual([]);
    expect(await kept(w)).toEqual(NOT_SENT);
    expect(await readFile(turnFile(w, ID, 1), 'utf8')).toContain(TASK);
  });

  test('sent by name it starts the ferret and is typed once, also when two devices press at once', async () => {
    for (const make of [stoppedFirst, startFailed]) {
      const w = await make();
      const answers = await Promise.all([send(w), send(w)]);
      expect(answers.map(reason)).toEqual([undefined, GONE]);
      expect(typed(w)).toEqual([first(w)]);
      expect(await kept(w)).toEqual({});
      expect(reason(await send(w))).toBe(GONE);
    }
  });

  test('Resume starts only, after a stop and after a failed start; the words still stand, and are sent once to the ferret that runs', async () => {
    for (const make of [stoppedFirst, startFailed]) {
      const w = await make();
      expect((await resume(w)).ok).toBe(true);
      expect([...typed(w), ...queued(w)]).toEqual([]);
      // It never ran: nobody is told that a conversation of it is missing.
      expect(w.history.filter(event => event.type === 'session.conversation_not_found')).toEqual([]);
      expect(await kept(w)).toEqual(NOT_SENT);
      now(w, 'idle');
      const answers = await Promise.all([send(w), send(w)]);
      expect(answers.map(reason)).toEqual([undefined, GONE]);
      expect([...typed(w), ...queued(w)]).toEqual([first(w)]);
      expect(await kept(w)).toEqual({});
    }
  });

  test('new words typed first start the ferret alone; the old ones stay, and go into its queue while it works', async () => {
    const w = await startFailed();
    expect((await say(w, 'Look at the shed.')).ok).toBe(true);
    expect(typed(w)).toEqual([turnFileInstruction(turnFile(w, ID, 2))]);
    expect(await kept(w)).toEqual(NOT_SENT);
    now(w, 'working');
    expect((await send(w)).ok).toBe(true);
    expect(queued(w)).toEqual([first(w)]);
    expect(await kept(w)).toEqual({});
  });

  test('one that was left can be sent after a later stop as well: it starts the ferret with it', async () => {
    const w = await stoppedFirst();
    await resume(w);
    await w.service.stop(ID, 'now');
    expect(await kept(w)).toEqual(NOT_SENT);
    expect((await send(w)).ok).toBe(true);
    expect(typed(w)).toEqual([first(w)]);
    expect(await kept(w)).toEqual({});
  });

  test('a restart of the daemon types nothing of it and forgets nothing', async () => {
    const before = await stoppedFirst();
    expect((await resume(before)).ok).toBe(true);
    const after = await world([before.registry.get(ID) as FerretRecord], before.reuse);
    expect(after.registry.get(ID)?.state).toBe('working');
    expect(await after.service.recoverFirstTurn(ID, after.runner)).toBe('not-first');
    expect(typed(after)).toEqual([]);
    expect(await kept(after)).toEqual(NOT_SENT);
  });

  test('a pane that takes nothing just now leaves it not sent, and says so', async () => {
    const w = await stoppedFirst();
    await resume(w);
    const { deliver } = w.runner;
    const occupied = async () => {
      throw new FakeRunnerFailure({ kind: 'composer_occupied', draft: 'half a word' });
    };
    for (const state of ['idle', 'working'] as const) {
      now(w, state);
      w.runner.deliver = occupied;
      w.runner.queue = occupied;
      expect(reason(await send(w))).toContain('still not sent');
      expect(await kept(w)).toEqual(NOT_SENT);
    }
    // Its turn ended between the look and the key: its prompt is tried.
    w.runner.deliver = deliver;
    w.runner.queue = async () => {
      throw new FakeRunnerFailure({ kind: 'not_ready', why: 'busy' });
    };
    expect((await send(w)).ok).toBe(true);
    expect(typed(w)).toEqual([first(w)]);
  });

  test('while it is only starting nothing is typed into it: the message is still not sent, and goes once it runs', async () => {
    const w = await stoppedFirst();
    await resume(w);
    now(w, 'starting');
    expect(reason(await send(w))).toContain('still not sent');
    expect([...typed(w), ...queued(w)]).toEqual([]);
    expect(await kept(w)).toEqual(NOT_SENT);
    now(w, 'idle');
    expect((await send(w)).ok).toBe(true);
    expect(typed(w)).toEqual([first(w)]);
  });

  test('one whose sending began and was never proved is never sent again, and can be thrown away', async () => {
    const w = await stoppedFirst();
    await resume(w);
    now(w, 'idle');
    let during: unknown;
    w.runner.deliver = async (_handle, delivery: RunnerDelivery) => {
      await delivery.beforeWrite?.();
      during = await kept(w);
      throw new FakeRunnerFailure({ kind: 'unconfirmed', stranded: false });
    };
    expect(reason(await send(w))).toContain('look in the chat');
    // While it is handed over nobody is told that it may be lost.
    expect(during).toEqual({});
    expect(await kept(w)).toEqual({ messageUnsure: true });
    expect(reason(await send(w))).toBe(GONE);
    expect(await w.service.dropFirstMessage(ID)).toBe(true);
    expect(await kept(w)).toEqual({});
  });

  test('a start that failed after the typing began shows the words as ones that may have arrived', async () => {
    const w = await world();
    w.runner.deliver = async (_handle, delivery: RunnerDelivery) => {
      await delivery.beforeWrite?.();
      throw new FakeRunnerFailure({ kind: 'unconfirmed', stranded: false });
    };
    expect((await w.service.start({ folder: '/work', by: 'owner', prompt: TASK }, PERSON_ORIGIN)).ok).toBe(false);
    expect(await kept(w)).toEqual({ messageUnsure: true });
    expect(reason(await send(w))).toBe(GONE);
  });

  test('left lying in the input box it is not called sent', async () => {
    const w = await stoppedFirst();
    await resume(w);
    now(w, 'working');
    w.runner.queueOutcome = 'typed';
    expect((await send(w)).ok).toBe(false);
    expect(await kept(w)).toEqual({ messageUnsure: true });
  });

  test('thrown away it is gone, and no start types it', async () => {
    const w = await startFailed();
    expect(await w.service.dropFirstMessage(ID)).toBe(true);
    expect(await w.service.dropFirstMessage(ID)).toBe(false);
    expect(await w.service.dropFirstMessage(IDS[3] as FerretId)).toBe(false);
    expect(await kept(w)).toEqual({});
    expect((await w.service.resume(ID, undefined, { origin: PERSON_ORIGIN })).ok).toBe(true);
    expect(typed(w)).toEqual([]);
  });

  test('a restart does not wait behind it either, and types it itself, once: nobody stopped the ferret', async () => {
    const w = await world();
    let restarted: Awaited<ReturnType<typeof send>> | undefined;
    await whileItWaits(w, async () => {
      restarted = await w.service.resume(ID, undefined, {
        origin: PERSON_ORIGIN,
        actor: 'daemon',
        replaceLiveTerminal: true,
      });
    });
    expect(restarted?.ok).toBe(true);
    expect(typed(w)).toEqual([first(w)]);
    expect(await kept(w)).toEqual({});
  });

  test('Restart and then Stop at once, while the first typing waits: the last press counts, and the ferret stands stopped', async () => {
    const w = await world();
    let restarted: ReturnType<typeof send> | undefined;
    await whileItWaits(w, async () => {
      restarted = w.service.resume(ID, undefined, {
        origin: PERSON_ORIGIN,
        actor: 'daemon',
        replaceLiveTerminal: true,
      });
      await w.service.stop(ID, 'now');
    });
    await restarted;
    expect(w.registry.get(ID)?.state).toBe('stopped');
    expect([await kept(w), typed(w).length]).toEqual([NOT_SENT, 0]);
  });

  test('a restart that could not start it again or could not look, and a move, leave the first typing alone: it is finished', async () => {
    for (const how of ['cannot start', 'cannot look', 'move'] as const) {
      const move = how === 'move';
      const w = await world();
      const screen = Promise.withResolvers<void>();
      const asked = Promise.withResolvers<void>();
      const deliver = w.runner.deliver.bind(w.runner);
      w.runner.deliver = async (...args) => {
        asked.resolve();
        await screen.promise;
        return await deliver(...args);
      };
      const started = w.service.start({ folder: '/work', by: 'owner', prompt: TASK }, PERSON_ORIGIN);
      await asked.promise;
      const { harness } = w.ports;
      // The move could start very well: it calls nothing off because it is a move.
      if (!move)
        (w.ports as { harness: unknown }).harness = () => {
          if (how === 'cannot look') throw new Error('unreadable');
          return undefined;
        };
      const restarted = w.service.resume(ID, undefined, {
        origin: PERSON_ORIGIN,
        actor: 'daemon',
        replaceLiveTerminal: true,
        ...(move ? { target: { harness: 'claude-code' } as never } : {}),
      });
      await Bun.sleep(5);
      (w.ports as { harness: unknown }).harness = harness;
      screen.resolve();
      expect((await started).ok).toBe(true);
      expect(typed(w)[0]).toBe(first(w));
      await restarted;
    }
  });

  test('a ferret that has none is sent none, and nothing is started for it', async () => {
    const w = await world();
    await w.service.start({ folder: '/work', by: 'owner' }, PERSON_ORIGIN);
    await w.service.stop(ID, 'now');
    const starts = w.runner.starts;
    expect(reason(await send(w))).toBe(GONE);
    expect(w.runner.starts).toBe(starts);
  });
});

test('the ledger has the last word right before the first key: one that it does not admit is not typed, at the prompt or into the queue', async () => {
  for (const busy of [false, true])
    for (const standing of ['settled', 'unsettled', 'conflict'] as const) {
      const runner = new FakeRunner();
      let settled = 0;
      const fate = await handFirstMessage({
        runner,
        handle: runner.adoptable(ID),
        ferret: ID,
        text: 'the first message',
        busy,
        stopFirst: new StopFirst(),
        stands: () => true,
        pause: async () => {},
        admit: async () => standing,
        settle: async () => {
          settled += 1;
        },
      });
      expect([fate, runner.deliveries.length, runner.queued.length, settled]).toEqual(['gone', 0, 0, 0]);
    }
});
