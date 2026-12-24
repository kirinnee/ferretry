/** After a COMPUTER restart a member that ended as terminal_gone counts as live for ten minutes, so never two builders work in one folder. */
import { describe, expect, test } from 'bun:test';
import { RESTART_GRACE_MS, ferretsAdapter } from '../../daemon/lib/rounds/adapters.ts';

const T0 = Date.parse('2026-12-24T12:00:00.000Z');
const world = (cause: unknown, agoMs: number, skipped: readonly string[] = []) => {
  const api = {
    get: async () => ({ state: 'stopped', cause, stateAt: new Date(T0 - agoMs).toISOString() }),
    lastAutoResume: async () => ({
      at: new Date(T0).toISOString(),
      resumed: 0,
      skipped: skipped.map(sessionId => ({ sessionId, reason: 'no' })),
    }),
  };
  return ferretsAdapter(api as never, () => T0);
};

describe('standing of a stopped member', () => {
  test('ended as terminal_gone less than ten minutes ago: still live', async () => {
    expect(await world({ kind: 'terminal_gone' }, 60_000).standing('b')).toBe('live');
    expect(await world({ kind: 'terminal_gone' }, RESTART_GRACE_MS - 1).standing('b')).toBe('live');
  });
  test('ten minutes or more: ended', async () => {
    expect(await world({ kind: 'terminal_gone' }, RESTART_GRACE_MS).standing('b')).toBe('ended');
  });
  test('the resume said a final no for it: ended at once', async () => {
    expect(await world({ kind: 'terminal_gone' }, 60_000, ['b']).standing('b')).toBe('ended');
    expect(await world({ kind: 'terminal_gone' }, 60_000, ['other']).standing('b')).toBe('live');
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
});
