import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { type TailsDeps, wireTails } from '../../../../daemon/modules/tails.ts';

type HostState = Parameters<Parameters<TailsDeps['kernel']['hosted']['onState']>[1]>[0];

/** The daemon's wiring over a driven clock, a hosted port that records, and two ferrets (one stopped). */
function world(asking: 'stamp' | 'tail-file' | 'both' = 'stamp') {
  const clock = fixedClock();
  /** Whether the host answers, and what the harness says its tail file is. */
  const answers: { ok: boolean; format?: string } = { ok: false };
  const calls: string[] = [];
  const asked: string[] = [];
  const state: { listener?: (state: HostState) => void } = {};
  const stops: (() => void | Promise<void>)[] = [];
  const events = new Map<string, (body: unknown) => void>();
  const closed = { ok: false, error: { code: 'closed', sentence: 'closed' } };
  const peer = {
    call: async (_id: string, method: string) => {
      calls.push(method);
      return answers.ok ? { ok: true, value: null } : closed;
    },
    cancel: () => undefined,
    onEvent: (name: string, listener: (body: unknown) => void) => {
      events.set(name, listener);
      return () => void events.delete(name);
    },
    open: () => () => undefined,
  };
  const ferrets = [
    { id: 'live', state: 'running', harness: 'fake' },
    { id: 'gone', state: 'stopped', harness: 'fake' },
  ];
  const tails = wireTails({
    kernel: {
      clock,
      hosted: {
        peer: () => peer as never,
        onState: (_kind, listener) => {
          state.listener = listener;
          return () => void delete state.listener;
        },
      },
      lifecycle: { onStop: stop => void stops.push(stop) } as TailsDeps['kernel']['lifecycle'],
    },
    loaded: async () => undefined,
    registry: {
      list: () => ferrets as never,
      get: id => ferrets.find(ferret => ferret.id === id) as never,
    },
    harnessOf: () => ({
      ...(asking === 'tail-file' || asking === 'both'
        ? {
            tailFile: async (ferret: string) => {
              asked.push(`tail-file:${ferret}`);
              return {
                file: `/h/${ferret}.jsonl`,
                ...(answers.format === undefined ? {} : { format: answers.format }),
              };
            },
          }
        : {}),
      ...(asking === 'stamp' || asking === 'both'
        ? {
            transcriptStamp: async (ferret: string) => {
              asked.push(ferret);
              return { file: `/h/${ferret}.jsonl` };
            },
          }
        : {}),
    }),
  });
  return { answers, clock, tails, state, stops, asked, calls, events, ferrets };
}

const settled = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

describe('which file the roster asks a harness for', () => {
  test('a harness that names a tail file is asked that and only that; the live readout’s stamp is not touched', async () => {
    const { tails, asked } = world('tail-file');
    tails.refresh('live');
    await settled();
    expect(asked).toEqual(['tail-file:live']);
  });

  test('a harness with both is asked its tail file first and the stamp not at all', async () => {
    const { tails, asked } = world('both');
    tails.refresh('live');
    await settled();
    expect(asked).toEqual(['tail-file:live']);
  });
});

describe('the tails wiring', () => {
  test('publishes the mirror to the ferrets port', () => {
    const { tails } = world();
    expect(tails.port.tailFeed).toBeDefined();
    expect(tails.port.tailView?.('live' as never)).toBeUndefined();
  });

  test('says the host is down from its park until it is up again, once, whatever the slow retries pass through', () => {
    const { tails, state } = world();
    const heard: boolean[] = [];
    const cancel = tails.port.tailHost.onDown(() => heard.push(tails.port.tailHost.down()));
    const seen = (['starting', 'restarting', 'parked', 'starting', 'restarting', 'parked', 'up'] as const).map(next => {
      state.listener?.(next);
      return tails.port.tailHost.down();
    });
    expect(seen).toEqual([false, false, true, true, true, true, false]);
    expect(heard).toEqual([true]);
    cancel();
    state.listener?.('parked');
    expect(heard).toEqual([true]);
  });

  test('asks the harness of every ferret that is not stopped, on a refresh and when the host comes up', async () => {
    // Arrange
    const { tails, state, asked } = world();

    // Act
    tails.refresh('live');
    await settled();
    state.listener?.('up');
    await settled();

    // Assert
    expect(asked).toEqual(['live', 'live']);
  });

  test('sweeps only while the host is up: none before, one timer while up, none after it leaves', async () => {
    // Arrange
    const { clock, state, asked } = world();
    const sweeps = async (): Promise<number> => {
      const before = asked.length;
      await clock.advance(5_000);
      await settled();
      return asked.length - before;
    };

    // Act
    const beforeUp = await sweeps();
    state.listener?.('up');
    state.listener?.('up');
    await settled();
    const whileUp = await sweeps();
    state.listener?.('stopped');
    const afterwards = await sweeps();
    state.listener?.('up');
    await settled();
    const again = await sweeps();

    // Assert
    expect([beforeUp, whileUp, afterwards, again]).toEqual([0, 1, 0, 1]);
  });

  test('speaks to the Tail host once it is up, and a daemon stop ends the sweep and the listening', async () => {
    // Arrange
    const { tails, clock, state, stops, asked, calls } = world();
    tails.refresh('live');
    await settled();

    // Act
    state.listener?.('up');
    await settled();
    for (const stop of stops) await stop();
    const before = asked.length;
    await clock.advance(60_000);

    // Assert
    expect(calls.length).toBeGreaterThan(0);
    expect(state.listener).toBeUndefined();
    expect(asked).toHaveLength(before);
  });

  test('puts an announced send on the registered delivery, and stops listening on a daemon stop', async () => {
    // Arrange
    const { tails, state, stops, calls, events } = world();
    const texts: string[] = [];
    tails.port.registerTailDelivery({
      deliver: async request => {
        texts.push(request.text);
        return { result: 'acked' };
      },
    });
    state.listener?.('up');

    // Act
    events.get('tails.deliver')?.({ ferretId: 'live', sendId: 's1', n: 1, channel: 'typed', text: 'water the fern' });
    await settled();
    for (const stop of stops) await stop();

    // Assert
    expect(texts).toEqual(['water the fern']);
    expect(calls).toContain('tails.delivered');
    expect(events.has('tails.deliver')).toBe(false);
  });
  test('hands the turn watch look to the host as `tails.look` once the roster names the ferret and the host is up', async () => {
    // Arrange
    const { tails, state, calls } = world();
    const look = { frame: 'f1', status: 'masked screen', working: false, atPrompt: true, permission: false };
    tails.look('live', look);
    tails.refresh('live');
    await settled();
    tails.look('live', look); // the host is not up yet
    expect(calls.filter(call => call === 'tails.look')).toHaveLength(0);

    // Act
    state.listener?.('up');
    await settled();
    tails.look('live', look);
    tails.look('gone', look); // a stopped ferret has no tail
    tails.look('live', { frame: 'f2', working: false, atPrompt: true, permission: false }); // a runner with no status text gives the tail nothing
    await settled();

    // Assert
    expect(calls.filter(call => call === 'tails.look')).toHaveLength(1);
  });

  test('a screen already sent is sent again once the file is something else, though its path is the same', async () => {
    const { tails, state, calls, answers } = world('tail-file');
    answers.ok = true;
    const look = { frame: 'f1', status: 'masked screen', working: false, atPrompt: true, permission: false };
    const looks = () => calls.filter(call => call === 'tails.look').length;
    tails.refresh('live');
    state.listener?.('up');
    await settled();
    tails.look('live', look);
    await settled();
    tails.look('live', look);
    await settled();
    expect(looks()).toBe(1);
    answers.format = 'acp-v1';
    tails.refresh('live');
    await settled();
    tails.look('live', look);
    await settled();
    expect(looks()).toBe(2);
  });

  test('forgets what it sent of a ferret that left the roster', async () => {
    const { tails, state, calls, ferrets } = world();
    const look = { frame: 'f1', status: 'masked screen', working: false, atPrompt: true, permission: false };
    tails.refresh('live');
    state.listener?.('up');
    await settled();
    ferrets[0]!.state = 'stopped';
    tails.refresh('live');
    await settled();
    tails.look('live', look);
    await settled();
    expect(calls.filter(call => call === 'tails.look')).toHaveLength(0);
  });
});

describe('the process proof the ferrets port publishes', () => {
  test('a ferret placed on another machine, or one whose process cannot be read, proves nothing and asks no host', async () => {
    const w = world();
    const remote = { id: 'far', state: 'running', harness: 'fake', machine: 'other' };
    w.ferrets.push(remote as never);
    expect(await w.tails.port.tailProcess.observe('far' as never)).toBe(false);
    expect(await w.tails.port.tailProcess.observe('live' as never)).toBe(false); // no process identity offered
    expect(w.calls).not.toContain('tails.fence');
    const record = { version: { epoch: 1, seq: 1 }, source: { via: 'transcript' as const, offset: 0, length: 1 } };
    expect(w.tails.port.tailProcess.processOf('live' as never, record)).toBeUndefined();
  });
});
