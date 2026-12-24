import { describe, expect, test } from 'bun:test';
import { fixedClock, settle } from '@ferretry/kernel/testing';
import { FIRST_TAILS_LIMIT_MS, type TailsDeps, wireTails } from '../../../../daemon/modules/tails.ts';

type HostState = Parameters<Parameters<TailsDeps['kernel']['hosted']['onState']>[1]>[0];

const WRITTEN = 3;
const ok = (value: unknown) => ({ ok: true, value });
const turns = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await settle();
};

/**
 * A daemon that has just started: its ferrets are found on disk when `list()` is called, its Tail host says `stopped` until a
 * test moves it, and answers an attach and a read of the one running ferret only once `rows()` is called.
 */
function startedDaemon(options: { host?: boolean; hangs?: boolean } = {}) {
  const clock = fixedClock();
  let ferrets: { id: string; state: string; harness: string }[] = [];
  let listed: () => void = () => undefined;
  const loaded = new Promise<void>(resolve => {
    listed = resolve;
  });
  let written: () => void = () => undefined;
  const read = new Promise<void>(resolve => {
    written = resolve;
  });
  const state: { listener?: (state: HostState) => void } = {};
  const stops: (() => void | Promise<void>)[] = [];
  const head = { epoch: 1, seq: WRITTEN };
  const peer = {
    call: async (_id: unknown, method: string, body: unknown) => {
      if (options.hangs === true && method === 'tails.attach') return await new Promise(() => undefined);
      if (method === 'tails.resume') return ok({ boot: 'b', ferrets: [] });
      if (method === 'tails.attach') return ok(head);
      if (method !== 'tails.read') return ok(null);
      await read;
      const { after } = body as { after: number };
      const records = Array.from({ length: WRITTEN - after }, (_, i) => ({
        recordId: `r${after + 1 + i}`,
        epoch: 1,
        seq: after + 1 + i,
        kind: 'assistant-text',
        text: 'words',
      }));
      return ok({ records, gapBefore: false });
    },
    cancel: () => undefined,
    onEvent: () => () => undefined,
    open: () => () => undefined,
  };
  const tails = wireTails({
    kernel: {
      clock,
      hosted: {
        peer: () => peer as never,
        onState: (_kind, listener) => {
          if (options.host === false) return () => undefined;
          state.listener = listener;
          listener('stopped');
          return () => void delete state.listener;
        },
      },
      lifecycle: { onStop: stop => void stops.push(stop) } as TailsDeps['kernel']['lifecycle'],
    },
    loaded: async () => await loaded,
    registry: { list: () => ferrets as never, get: id => ferrets.find(ferret => ferret.id === id) as never },
    harnessOf: () => ({ transcriptStamp: async (ferret: string) => ({ file: `/h/${ferret}.jsonl` }) }),
  });
  const answer = { given: false };
  void tails.port.tailHost.ready().then(() => {
    answer.given = true;
  });
  return {
    clock,
    tails,
    stops,
    answered: async (): Promise<boolean> => {
      await turns();
      return answer.given;
    },
    held: () => tails.port.tailView('f1' as never)?.all().length,
    host: (next: HostState) => state.listener?.(next),
    list: () => {
      ferrets = [{ id: 'f1', state: 'running', harness: 'fake' }];
      listed();
    },
    rows: () => written(),
  };
}

describe('when a daemon that has just started can say what a conversation holds', () => {
  test('not while its host starts, nor with an empty tail; only once the first rows are in', async () => {
    const daemon = startedDaemon();
    daemon.list();
    daemon.host('starting');
    const starting = await daemon.answered();
    daemon.host('up');
    const up = await daemon.answered();
    const heldThen = daemon.held();
    daemon.rows();

    expect([starting, up, await daemon.answered()]).toEqual([false, false, true]);
    expect([heldThen, daemon.held()]).toEqual([0, WRITTEN]);
  });

  test('a host that is up before the ferrets are read from disk: their tails are asked for at once, not at the next sweep', async () => {
    const daemon = startedDaemon();
    daemon.rows();
    daemon.host('up');
    const before = await daemon.answered();
    daemon.list();

    expect([before, await daemon.answered()]).toEqual([false, true]);
    expect(daemon.held()).toBe(WRITTEN);
  });

  test('a host that is parked is an answer: nobody waits for it', async () => {
    const daemon = startedDaemon();
    daemon.list();
    daemon.host('restarting');
    const restarting = await daemon.answered();
    daemon.host('parked');

    expect([restarting, await daemon.answered()]).toEqual([false, true]);
  });

  test('a tail that never answers holds nobody longer than the limit', async () => {
    const daemon = startedDaemon({ hangs: true });
    daemon.list();
    daemon.host('up');
    await turns();
    await daemon.clock.advance(FIRST_TAILS_LIMIT_MS - 1);
    const before = await daemon.answered();
    await daemon.clock.advance(1);

    expect([before, await daemon.answered()]).toEqual([false, true]);
  });

  test('a daemon with no Tail host answers at once', async () => {
    expect(await startedDaemon({ host: false }).answered()).toBe(true);
  });

  test('once answered it stays so, also while the host is away and comes back', async () => {
    const daemon = startedDaemon();
    daemon.list();
    daemon.rows();
    daemon.host('up');
    await daemon.answered();
    daemon.host('restarting');
    let again = false;
    void daemon.tails.port.tailHost.ready().then(() => {
      again = true;
    });
    await turns();

    expect(again).toBe(true);
  });

  test('a daemon that stops leaves no limit running', async () => {
    const daemon = startedDaemon({ hangs: true });
    daemon.list();
    daemon.host('up');
    await turns();
    for (const stop of daemon.stops) await stop();
    const left = daemon.clock.pending();
    await daemon.clock.advance(FIRST_TAILS_LIMIT_MS);

    expect([left, daemon.clock.pending()]).toEqual([0, 0]);
  });
});
