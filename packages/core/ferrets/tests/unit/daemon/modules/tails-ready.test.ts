import { describe, expect, test } from 'bun:test';
import { fixedClock, settle } from '@ferretry/kernel/testing';
import { FIRST_ROWS_LIMIT_MS, type TailsDeps, wireTails } from '../../../../daemon/modules/tails.ts';

type HostState = Parameters<Parameters<TailsDeps['kernel']['hosted']['onState']>[1]>[0];

const WRITTEN = 3;
const ok = (value: unknown) => ({ ok: true, value });
const closed = { ok: false, error: { code: 'closed', sentence: 'closed' } };
const turns = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await settle();
};

/**
 * A daemon that has just started: its ferrets are found on disk when `list()` is called, and its Tail host says `stopped` until
 * a test moves it. `quick` and `slow` run and have written rows, which the host gives out once `rows(ferret)` is called;
 * `fresh` runs and has no file yet; `ended` is stopped.
 */
function startedDaemon(options: { host?: boolean; filesFound?: boolean } = {}) {
  const clock = fixedClock();
  let ferrets: { id: string; state: string; harness: string }[] = [];
  let listed: () => void = () => undefined;
  const loaded = new Promise<void>(resolve => {
    listed = resolve;
  });
  const written = new Set<string>();
  const state: { now: HostState; listener?: (state: HostState) => void } = { now: 'stopped' };
  const reads: { readonly ferret: string; readonly give: () => void; readonly end: () => void }[] = [];
  const stops: (() => void | Promise<void>)[] = [];
  const said: string[] = [];
  const peer = {
    call: async (_id: unknown, method: string, body: unknown) => {
      if (state.now !== 'up') return closed;
      if (method === 'tails.resume') return ok({ boot: 'b', ferrets: [] });
      if (method === 'tails.attach') return ok({ epoch: 1, seq: WRITTEN });
      if (method !== 'tails.read') return ok(null);
      const { ferretId, after } = body as { ferretId: string; after: number };
      const page = ok({
        records: Array.from({ length: WRITTEN - after }, (_, i) => ({
          recordId: `r${after + 1 + i}`,
          epoch: 1,
          seq: after + 1 + i,
          kind: 'assistant-text',
          text: 'words',
        })),
        gapBefore: false,
      });
      if (written.has(ferretId)) return page;
      return await new Promise(resolve => {
        reads.push({ ferret: ferretId, give: () => resolve(page), end: () => resolve(closed) });
      });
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
    startReport: message => void said.push(message),
    registry: { list: () => ferrets as never, get: id => ferrets.find(ferret => ferret.id === id) as never },
    harnessOf: () => ({
      transcriptStamp: async (ferret: string) => {
        if (options.filesFound === false) return await new Promise<undefined>(() => undefined);
        return ferret === 'fresh' ? undefined : { file: `/h/${ferret}.jsonl` };
      },
    }),
  });
  const { tailHost } = tails.port;
  const answered = new Set<string>();
  const ask = (ferret: string): void => {
    void tailHost.ready(ferret as never).then(() => answered.add(ferret));
  };
  for (const ferret of ['quick', 'slow', 'fresh', 'ended', 'unknown']) ask(ferret);
  return {
    clock,
    stops,
    said,
    answered: async (): Promise<string[]> => {
      await turns();
      return [...answered].sort();
    },
    held: (ferret: string) => tails.port.tailView(ferret as never)?.all().length,
    late: (ferret: string) => tailHost.late(ferret as never),
    host: (next: HostState) => {
      state.now = next;
      if (next !== 'up') for (const read of reads.splice(0)) read.end();
      state.listener?.(next);
    },
    list: (more = 0) => {
      ferrets = [
        ...Array.from({ length: more }, (_, i) => ({ id: `more-${i}`, state: 'running', harness: 'fake' })),
        { id: 'quick', state: 'running', harness: 'fake' },
        { id: 'slow', state: 'running', harness: 'fake' },
        { id: 'fresh', state: 'running', harness: 'fake' },
        { id: 'ended', state: 'stopped', harness: 'fake' },
      ];
      listed();
    },
    rows: (ferret: string) => {
      written.add(ferret);
      for (const read of reads) if (read.ferret === ferret) read.give();
    },
  };
}

const ALL = ['ended', 'fresh', 'quick', 'slow', 'unknown'];

describe('when a daemon that has just started can say what a conversation holds', () => {
  test('each ferret waits for its own first rows and for nobody else’s; one with no tail waits only for the first look', async () => {
    const daemon = startedDaemon();
    daemon.list();
    daemon.host('starting');
    const starting = await daemon.answered();
    daemon.host('up');
    const up = await daemon.answered();
    const empty = daemon.held('quick');
    daemon.rows('quick');
    const quick = await daemon.answered();

    expect([starting, up, quick]).toEqual([[], ['ended', 'fresh', 'unknown'], ['ended', 'fresh', 'quick', 'unknown']]);
    expect([empty, daemon.held('quick'), daemon.held('slow')]).toEqual([0, WRITTEN, 0]);
    daemon.rows('slow');
    expect(await daemon.answered()).toEqual(ALL);
  });

  test('a host that is up before the ferrets are read from disk: their tails are asked for at once, not at the next sweep', async () => {
    const daemon = startedDaemon();
    daemon.rows('quick');
    daemon.rows('slow');
    daemon.host('up');
    const before = await daemon.answered();
    daemon.list();

    expect([before, await daemon.answered()]).toEqual([[], ALL]);
    expect(daemon.held('quick')).toBe(WRITTEN);
  });

  test('a host that ends before the first rows and comes back: the wait goes on until they are in', async () => {
    const daemon = startedDaemon();
    daemon.list();
    daemon.host('up');
    await turns();
    daemon.host('restarting');
    const away = await daemon.answered();
    daemon.rows('quick');
    daemon.host('up');

    expect(away).not.toContain('quick');
    expect(await daemon.answered()).toContain('quick');
    expect(daemon.held('quick')).toBe(WRITTEN);
  });

  test('a host that is parked is an answer: nobody waits for it', async () => {
    const daemon = startedDaemon();
    daemon.list();
    daemon.host('restarting');
    const restarting = await daemon.answered();
    daemon.host('parked');

    expect([restarting, await daemon.answered()]).toEqual([[], ALL]);
  });

  test('a tail that never answers is waited for until the limit, and is late until its rows are in', async () => {
    const daemon = startedDaemon();
    daemon.list();
    daemon.rows('quick');
    daemon.host('up');
    await turns();
    await daemon.clock.advance(FIRST_ROWS_LIMIT_MS - 1);
    const before = [await daemon.answered(), daemon.late('slow')];
    await daemon.clock.advance(1);

    expect(before).toEqual([['ended', 'fresh', 'quick', 'unknown'], false]);
    expect(await daemon.answered()).toEqual(ALL);
    expect([daemon.late('slow'), daemon.late('quick'), daemon.late('ended')]).toEqual([true, false, false]);
    daemon.rows('slow');
    await turns();
    expect([daemon.late('slow'), daemon.held('slow')]).toEqual([false, WRITTEN]);
  });

  test('a daemon with no Tail host answers at once', async () => {
    const daemon = startedDaemon({ host: false });
    expect(await daemon.answered()).toEqual(ALL);
    expect(daemon.said).toEqual([]);
  });

  test('one line per start says how long the chats waited, with counts and no names', async () => {
    const daemon = startedDaemon();
    daemon.list();
    daemon.host('up');
    await turns();
    daemon.clock.advance(1_200);
    daemon.rows('quick');
    await turns();
    expect(daemon.said).toEqual([]);
    daemon.clock.advance(FIRST_ROWS_LIMIT_MS - 1_200);
    daemon.rows('slow');
    await turns();
    daemon.host('parked');
    await turns();
    expect(daemon.said).toEqual([
      'after this start 3 ferrets run and the logs of 2 were found; 1 of these had their first rows, the last 1200 ms after the ferrets were loaded, 1 had none yet after 5000 ms',
    ]);
  });

  test('a Tail host that rests before the limit is said at once, and once', async () => {
    const daemon = startedDaemon();
    daemon.list();
    daemon.host('up');
    await turns();
    daemon.clock.advance(400);
    daemon.host('parked');
    await turns();
    daemon.clock.advance(FIRST_ROWS_LIMIT_MS);
    await turns();
    expect(daemon.said).toEqual([
      'after this start 3 ferrets run and the logs of 2 were found; 0 of these had their first rows, 2 had none yet after 400 ms',
    ]);
  });

  test('the worst start is said too: so many slow logs that none was found when the limit ran out', async () => {
    const daemon = startedDaemon({ filesFound: false });
    daemon.list(45);
    daemon.host('up');
    for (let passed = 0; passed < FIRST_ROWS_LIMIT_MS; passed += 500) {
      await turns();
      daemon.clock.advance(500);
    }
    await turns();
    expect(daemon.said).toEqual([
      'after this start 48 ferrets run and the logs of 0 were found; 0 of these had their first rows, 0 had none yet after 5000 ms',
    ]);
    expect(await daemon.answered()).toEqual(ALL);
  });

  test('a daemon that stops while somebody waits leaves nothing running', async () => {
    const daemon = startedDaemon();
    daemon.list();
    daemon.host('up');
    await turns();
    for (const stop of daemon.stops) await stop();
    const limit = daemon.late('slow');
    await turns();

    expect(await daemon.answered()).toEqual(ALL);
    expect([limit, daemon.clock.pending()]).toEqual([true, 0]);
  });
});
