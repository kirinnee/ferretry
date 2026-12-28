/**
 * After a COMPUTER restart a member of a run whose terminal vanished counts as live for ten minutes, so never two builders work in one
 * folder. When the wait is over it is stopped first and only then called ended, or Ferretry would bring the old one back beside the new one.
 */
import { describe, expect, test } from 'bun:test';
import { RESUME_LEFT_TO_WARDEN } from '@ferretry/core-ferrets/contract';
import { ferretsAdapter } from '../../daemon/lib/rounds/adapters.ts';
import { RESTART_GRACE_MS, standingAfterRestart, waitsForRestart } from '../../daemon/lib/rounds/restart-wait.ts';
import { HEAD_A } from '../support/rounds-facts.ts';
import { rig, toReviewing } from '../support/rounds-rig.ts';

const T0 = Date.parse('2026-12-24T12:00:00.000Z');

/** `bootAgoMs`: how long ago this daemon started (the adapter is built at start). `member`: whether a run names the ferret as a role. */
const world = (
  cause: unknown,
  agoMs: number,
  skipped: readonly string[] = [],
  bootAgoMs = 120_000,
  options: {
    readonly reportAgoMs?: number;
    readonly stopThrows?: boolean;
    readonly member?: boolean;
    readonly why?: string;
  } = {},
) => {
  let now = T0 - bootAgoMs;
  const stops: unknown[][] = [];
  const api = {
    get: async () => ({ state: 'stopped', cause, stateAt: new Date(T0 - agoMs).toISOString() }),
    lastAutoResume: async () => ({
      at: new Date(T0 - (options.reportAgoMs ?? 0)).toISOString(),
      resumed: 0,
      skipped: skipped.map(sessionId => ({ sessionId, reason: options.why ?? 'no' })),
    }),
    stop: async (...args: unknown[]) => {
      stops.push(args);
      if (options.stopThrows) throw new Error('refused');
    },
  };
  const adapter = ferretsAdapter(api as never, { nowMs: () => now, isMember: async () => options.member !== false });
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
  test('the wait never outlasts ten minutes after Ferretry started, however fresh the end looks', async () => {
    // Ferretry started eleven minutes ago; the terminal "ended" one minute ago (a late settle): no wait.
    expect(await world({ kind: 'terminal_gone' }, 60_000, [], RESTART_GRACE_MS + 60_000).standing('b')).toBe('ended');
  });
  test('the resume said a final no for it: ended at once', async () => {
    expect(await world({ kind: 'terminal_gone' }, 60_000, ['b']).standing('b')).toBe('ended');
    expect(await world({ kind: 'terminal_gone' }, 60_000, ['other']).standing('b')).toBe('live');
  });
  test('the resume left it to the Warden, which brings it back a moment later: still waited for, and not stopped', async () => {
    const handed = world({ kind: 'terminal_gone' }, 60_000, ['b'], 120_000, { why: RESUME_LEFT_TO_WARDEN });
    expect(await handed.standing('b')).toBe('live');
    expect(handed.stops).toEqual([]);
    const tooLong = world({ kind: 'terminal_gone' }, RESTART_GRACE_MS, ['b'], RESTART_GRACE_MS, {
      why: RESUME_LEFT_TO_WARDEN,
    });
    expect(await tooLong.standing('b')).toBe('ended');
    expect(tooLong.stops).toHaveLength(1);
  });
  test('one terminal that dies in the middle of the day is ended at once: nothing of ours waits for it', async () => {
    // The daemon started three hours ago; the terminal died one minute ago.
    expect(await world({ kind: 'terminal_gone' }, 60_000, [], 3 * 3_600_000).standing('b')).toBe('ended');
  });
  test('ended before this daemon started (an old end): ended', async () => {
    expect(await world({ kind: 'terminal_gone' }, 30 * 60_000, [], 5 * 60_000).standing('b')).toBe('ended');
  });
  test('Ferretry restarted twice: the end of the first restart is old for the second one, the end of the second is waited for', async () => {
    // The second start was 2 minutes ago; the member ended 40 minutes ago (first restart): ended. Ended 90 s ago (second): live.
    expect(await world({ kind: 'terminal_gone' }, 40 * 60_000, [], 120_000).standing('b')).toBe('ended');
    expect(await world({ kind: 'terminal_gone' }, 90_000, [], 120_000).standing('b')).toBe('live');
  });
  test('any other end is ended at once: a person stopped it, a limit stopped it, it completed, it crashed', async () => {
    for (const kind of ['stopped', 'completed', 'start_failed', 'agent_crashed', 'clean_exit']) {
      const each = world({ kind }, 1_000);
      expect(await each.standing('b')).toBe('ended');
      expect(each.stops).toEqual([]);
    }
    expect(await world(undefined, 1_000).standing('b')).toBe('ended');
  });
  test('a ferret that is up is live, and an unknown one is gone', async () => {
    const restart = { nowMs: () => T0, isMember: async () => true };
    expect(await ferretsAdapter({ get: async () => ({ state: 'working' }) } as never, restart).standing('b')).toBe(
      'live',
    );
    expect(await ferretsAdapter({ get: async () => undefined } as never, restart).standing('b')).toBe('gone');
  });
  test('no restart given = today: terminal_gone is ended at once, nothing is waited for or stopped', async () => {
    const stops: unknown[] = [];
    const api = {
      get: async () => ({
        state: 'stopped',
        cause: { kind: 'terminal_gone' },
        stateAt: new Date(T0 - 20_000).toISOString(),
      }),
      stop: async (...args: unknown[]) => void stops.push(args),
    };
    expect(await ferretsAdapter(api as never).standing('b')).toBe('ended');
    expect(stops).toEqual([]);
  });
  test("a ferret no run names as a role (a lead's own helper) is ended as today: no wait, no stop", async () => {
    const outsider = world({ kind: 'terminal_gone' }, 60_000, [], 120_000, { member: false });
    expect(await outsider.standing('b')).toBe('ended');
    expect(outsider.stops).toEqual([]);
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
  test('a stop that fails answers live, and the wait itself stops nothing', async () => {
    expect(await world({ kind: 'terminal_gone' }, 60_000, ['b'], 120_000, { stopThrows: true }).standing('b')).toBe(
      'live',
    );
    const waiting = world({ kind: 'terminal_gone' }, 60_000);
    expect(await waiting.standing('b')).toBe('live');
    expect(waiting.stops).toEqual([]);
  });
  test('a skip report older than the end does not count', async () => {
    const old = world({ kind: 'terminal_gone' }, 60_000, ['b'], 120_000, { reportAgoMs: 3_600_000 });
    expect(await old.standing('b')).toBe('live');
    expect(old.stops).toEqual([]);
  });
});

describe('the rule alone, for any caller (no runner, no store)', () => {
  const base = { cause: 'terminal_gone', endedAtMs: T0 - 20_000, bootedAtMs: T0 - 60_000, nowMs: T0 };
  test('waits only for a terminal that vanished after this start, in the first ten minutes', () => {
    expect(waitsForRestart(base)).toBe(true);
    expect(waitsForRestart({ ...base, cause: 'stopped' })).toBe(false);
    expect(waitsForRestart({ ...base, endedAtMs: base.bootedAtMs - 61_000 })).toBe(false);
    expect(waitsForRestart({ ...base, endedAtMs: base.bootedAtMs - 30_000 })).toBe(true);
    expect(waitsForRestart({ ...base, nowMs: base.bootedAtMs + RESTART_GRACE_MS })).toBe(false);
  });
  const member = (over: Partial<Parameters<typeof standingAfterRestart>[0]> = {}) => {
    const stops: string[] = [];
    return {
      stops,
      input: { ...base, resumeSaidNo: async () => false, stop: async () => void stops.push('stop'), ...over },
    };
  };
  test('live while waited for; ended with ONE stop first once the resume said no or the time is over', async () => {
    const waiting = member();
    expect(await standingAfterRestart(waiting.input)).toBe('live');
    expect(waiting.stops).toEqual([]);
    const no = member({ resumeSaidNo: async () => true });
    expect(await standingAfterRestart(no.input)).toBe('ended');
    expect(no.stops).toEqual(['stop']);
    const late = member({ nowMs: base.bootedAtMs + RESTART_GRACE_MS });
    expect(await standingAfterRestart(late.input)).toBe('ended');
    expect(late.stops).toEqual(['stop']);
  });
  test('a failed stop answers live; any other end is final and stops nothing', async () => {
    expect(
      await standingAfterRestart(
        member({
          resumeSaidNo: async () => true,
          stop: async () => {
            throw new Error('refused');
          },
        }).input,
      ),
    ).toBe('live');
    const person = member({ cause: 'stopped' });
    expect(await standingAfterRestart(person.input)).toBe('ended');
    expect(person.stops).toEqual([]);
  });
});

/** The runner over the real adapter: a builder whose terminal vanished in a computer restart, with the run's own role rows. */
const restartRig = async (
  cause: string,
  ended: 'with-restart' | 'without-restart' = 'with-restart',
  pick: 'builder' | 'reviewer' = 'builder',
  /** What Ferretry's resume wrote down for this member; nothing: it made no report. */
  skippedWhy?: string,
) => {
  const r = await rig();
  await r.ticks(2);
  let builder = r.fakes.ferretOf(1, 'builder');
  if (pick === 'reviewer') {
    r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_A, status: 'pass' }] };
    builder = await toReviewing(r, HEAD_A, 1);
  }
  const events: string[] = [];
  const state = { stopped: true, cause: { kind: cause } as { kind: string }, stateAt: r.fakes.now - 20_000 };
  const api = {
    get: async () =>
      state.stopped
        ? { state: 'stopped', cause: state.cause, stateAt: new Date(state.stateAt).toISOString() }
        : { state: 'working' },
    lastAutoResume: async () =>
      skippedWhy === undefined
        ? null
        : {
            at: new Date(state.stateAt + 1_000).toISOString(),
            resumed: 0,
            skipped: [{ sessionId: builder, reason: skippedWhy }],
          },
    stop: async (ferret: string) => {
      events.push(`stop ${ferret}`);
      state.cause = { kind: 'stopped' };
    },
  };
  let skew = 60_000; // the daemon came up one minute before "now"
  const restart = { nowMs: () => r.fakes.now - skew, isMember: (ferret: string) => r.rounds.isActiveMember(ferret) };
  const adapter = ferretsAdapter(api as never, ended === 'with-restart' ? restart : undefined);
  skew = 0;
  const original = r.fakes.ferrets.standing;
  r.fakes.ferrets.standing = async ferret =>
    ferret === builder ? await adapter.standing(ferret) : await original(ferret);
  const start = r.fakes.ferrets.start;
  r.fakes.ferrets.start = async request => {
    events.push(`start ${request.requestId}`);
    return await start(request);
  };
  const later = async (looks: number): Promise<void> => {
    for (let n = 0; n < looks; n += 1) {
      r.fakes.advance(15_000);
      await r.ticks(1);
    }
  };
  return { r, builder, state, events, later, adapter };
};

describe('a loop after a computer restart', () => {
  test('the builder is down for a while and Ferretry brings it back: there is still ONE builder and the round is not missed', async () => {
    const { r, state, later } = await restartRig('terminal_gone');
    await later(8);
    state.stopped = false; // Ferretry's own resume brought the old one back
    await later(3);
    expect(r.fakes.started).toHaveLength(1);
    expect((await r.round(1))?.missed).toBe(false);
    expect((await r.run())?.state).toBe('active');
  });
  test('the builder never comes back: after ten minutes it is stopped FIRST, then the round is missed and the next builder starts', async () => {
    const { r, builder, events, later } = await restartRig('terminal_gone');
    await later(30);
    expect(r.fakes.started).toHaveLength(1); // still waiting (7.5 minutes)
    await later(20);
    expect(r.fakes.started.length).toBeGreaterThan(1);
    const stopAt = events.indexOf(`stop ${builder}`);
    const nextStartAt = events.indexOf('start round:F12:2:builder');
    expect(stopAt).toBeGreaterThanOrEqual(0);
    expect(nextStartAt).toBeGreaterThan(stopAt);
    expect((await r.round(1))?.missed).toBe(true);
  });
  test('the Warden took the builder over and brings it back: it is not stopped, and there is still ONE builder', async () => {
    const { r, state, events, later } = await restartRig(
      'terminal_gone',
      'with-restart',
      'builder',
      RESUME_LEFT_TO_WARDEN,
    );
    await later(8);
    state.stopped = false; // the Warden brought it back
    await later(3);
    expect(r.fakes.started).toHaveLength(1);
    expect(events).toEqual([]);
    expect((await r.round(1))?.missed).toBe(false);
  });
  test('the Warden took it over and gave it up: ten minutes after the start it is stopped FIRST, then ONE new builder starts', async () => {
    const { builder, events, later } = await restartRig(
      'terminal_gone',
      'with-restart',
      'builder',
      RESUME_LEFT_TO_WARDEN,
    );
    await later(34);
    expect(events).toEqual([]); // 8.5 minutes of looks: still waited for
    await later(10);
    expect(events).toEqual([`stop ${builder}`, 'start round:F12:2:builder']);
  });
  test('the resume said a real no for it: no wait, stopped first, then ONE new builder starts', async () => {
    const { builder, events, later } = await restartRig(
      'terminal_gone',
      'with-restart',
      'builder',
      'Auto-resume after restart is off on this machine',
    );
    await later(3);
    expect(events).toEqual([`stop ${builder}`, 'start round:F12:2:builder']);
  });
  test('a REVIEWER in the restart: one reviewer, the round is not missed', async () => {
    const { r, state, later } = await restartRig('terminal_gone', 'with-restart', 'reviewer');
    await later(8);
    state.stopped = false;
    await later(3);
    expect(r.fakes.started.filter(each => each.requestId.includes('reviewer'))).toHaveLength(1);
    expect((await r.round(1))?.missed).toBe(false);
  });
  test('only a member of an ACTIVE run counts: after the run was stopped its ferret is ended as today, nothing waited for or stopped', async () => {
    const { r, builder, events, later, adapter } = await restartRig('terminal_gone');
    expect(await r.rounds.isActiveMember(builder)).toBe(true);
    expect(await r.rounds.isActiveMember('fy-nobody')).toBe(false);
    await r.service().stop({ kind: 'owner' }, 'F12', { reason: 'enough' });
    expect((await r.run())?.state).toBe('stopped');
    expect(await r.rounds.isActiveMember(builder)).toBe(false);
    await later(2);
    expect(await adapter.standing(builder)).toBe('ended');
    expect(events.filter(each => each.startsWith('stop'))).toEqual([]);
  });
  test('control: a builder that really completed (no restart) is missed at once, as before', async () => {
    const { r, later } = await restartRig('completed');
    await later(4);
    expect(r.fakes.started.length).toBeGreaterThan(1);
  });
  test('control: the same builder without the restart watch (today) is called dead at the first look and a second one starts', async () => {
    const { r, later } = await restartRig('terminal_gone', 'without-restart');
    await later(4);
    expect(r.fakes.started.length).toBeGreaterThan(1);
  });
});
