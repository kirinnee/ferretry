/** After a COMPUTER restart a member that ended as terminal_gone counts as live for ten minutes, so never two builders work in one folder. */
import { describe, expect, test } from 'bun:test';
import { RESTART_GRACE_MS, ferretsAdapter } from '../../daemon/lib/rounds/adapters.ts';

const T0 = Date.parse('2026-12-24T12:00:00.000Z');
/** `bootAgoMs`: how long ago this daemon started (the adapter is built at start). */
const world = (
  cause: unknown,
  agoMs: number,
  skipped: readonly string[] = [],
  bootAgoMs = 120_000,
  options: { readonly reportAgoMs?: number; readonly stopThrows?: boolean; readonly mark?: boolean } = {},
) => {
  let now = T0 - bootAgoMs;
  const stops: unknown[][] = [];
  const api = {
    get: async () => ({
      state: 'stopped',
      cause,
      stateAt: new Date(T0 - agoMs).toISOString(),
      ...(options.mark === false ? {} : { loopRun: { task: 'F12', generation: 1 } }),
    }),
    lastAutoResume: async () => ({
      at: new Date(T0 - (options.reportAgoMs ?? 0)).toISOString(),
      resumed: 0,
      skipped: skipped.map(sessionId => ({ sessionId, reason: 'no' })),
    }),
  };
  const adapter = ferretsAdapter(
    {
      ...api,
      stop: async (...args: unknown[]) => {
        stops.push(args);
        if (options.stopThrows) throw new Error('refused');
      },
    } as never,
    () => now,
  );
  now = T0;
  return Object.assign(adapter, { stops });
};

describe('standing of a stopped member', () => {
  test('ended as terminal_gone less than ten minutes ago: still live', async () => {
    expect(await world({ kind: 'terminal_gone' }, 60_000).standing('b')).toBe('live');
    expect(
      await world({ kind: 'terminal_gone' }, RESTART_GRACE_MS - 1, [], RESTART_GRACE_MS - 30_000).standing('b'),
    ).toBe('live');
  });
  test('ten minutes or more: ended', async () => {
    expect(await world({ kind: 'terminal_gone' }, RESTART_GRACE_MS).standing('b')).toBe('ended');
  });
  test('the resume said a final no for it: ended at once', async () => {
    expect(await world({ kind: 'terminal_gone' }, 60_000, ['b']).standing('b')).toBe('ended');
    expect(await world({ kind: 'terminal_gone' }, 60_000, ['other']).standing('b')).toBe('live');
  });
  test('one terminal that dies in the middle of the day is ended at once: nothing of ours waits for it', async () => {
    // The daemon started three hours ago; the terminal died one minute ago.
    expect(await world({ kind: 'terminal_gone' }, 60_000, [], 3 * 3_600_000).standing('b')).toBe('ended');
  });
  test('ended before this daemon started (an old end): ended', async () => {
    expect(await world({ kind: 'terminal_gone' }, 30 * 60_000, [], 5 * 60_000).standing('b')).toBe('ended');
  });
  test('any other end is ended at once: a person stopped it, it completed, it crashed', async () => {
    for (const kind of ['stopped', 'completed', 'start_failed', 'agent_crashed', 'clean_exit'])
      expect(await world({ kind }, 1_000).standing('b')).toBe('ended');
    expect(await world(undefined, 1_000).standing('b')).toBe('ended');
  });
  test('a ferret that is up is live, and an unknown one is gone', async () => {
    expect(await ferretsAdapter({ get: async () => ({ state: 'working' }) } as never, () => T0).standing('b')).toBe(
      'live',
    );
    expect(await ferretsAdapter({ get: async () => undefined } as never, () => T0).standing('b')).toBe('gone');
  });
  test('before it answers ended it writes the end down: one polite stop, so no pass, boot or Warden brings the old one back', async () => {
    const late = world({ kind: 'terminal_gone' }, RESTART_GRACE_MS, [], RESTART_GRACE_MS - 30_000);
    expect(await late.standing('b')).toBe('ended');
    expect(late.stops).toEqual([['b', 'polite', expect.any(String)]]);
    const midday = world({ kind: 'terminal_gone' }, 60_000, [], 3 * 3_600_000);
    expect(await midday.standing('b')).toBe('ended');
    expect(midday.stops).toHaveLength(1);
    const skipped = world({ kind: 'terminal_gone' }, 60_000, ['b']);
    expect(await skipped.standing('b')).toBe('ended');
    expect(skipped.stops).toHaveLength(1);
  });
  test('a stop that fails answers live, and the grace does not stop anything', async () => {
    expect(await world({ kind: 'terminal_gone' }, 60_000, ['b'], 120_000, { stopThrows: true }).standing('b')).toBe(
      'live',
    );
    const waiting = world({ kind: 'terminal_gone' }, 60_000);
    expect(await waiting.standing('b')).toBe('live');
    expect(waiting.stops).toEqual([]);
  });
  test('r6: a former role (no loop mark any more) that ended as terminal_gone is ended and nothing is stopped for it', async () => {
    const taken = world({ kind: 'terminal_gone' }, 60_000, [], 120_000, { mark: false });
    expect(await taken.standing('b')).toBe('ended');
    expect(taken.stops).toEqual([]);
  });
  test('a skip report older than the end does not count', async () => {
    const old = world({ kind: 'terminal_gone' }, 60_000, ['b'], 120_000, { reportAgoMs: 3_600_000 });
    expect(await old.standing('b')).toBe('live');
    expect(old.stops).toEqual([]);
  });
});
