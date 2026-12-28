import { describe, expect, test } from 'bun:test';
import { StopSchema, type StopInput } from '../../contract/stops.ts';
import {
  diedNeedsDecision,
  endOwnStop,
  notRestartedWords,
  ownStopOf,
  recordOwnStop,
  type OwnStopPorts,
} from '../../daemon/lib/stop-acts.ts';

const NOW = Date.parse('2026-12-24T20:00:00.000Z');

function ports(name: string | null = 'Worker', failReport = false) {
  const reported: StopInput[] = [];
  const settled: { key: string; why: string }[] = [];
  const own: OwnStopPorts = {
    report: async stop => {
      if (failReport) throw new Error('the store is unreadable');
      reported.push(stop);
    },
    settle: async (key, why) => {
      settled.push({ key, why });
    },
    nameOf: async () => name ?? undefined,
    nowMs: () => NOW,
  };
  return { own, reported, settled };
}

describe('the Warden’s own stops as open points', () => {
  test('are a stop of the Warden with the ferret named, a sentence of why, and how to start it again', () => {
    const { key, stop } = ownStopOf(
      { ferret: 'w1', kind: 'stuck', reason: 'it asked the same thing 9 times', launch: 'L1' },
      'Worker',
      NOW,
    );
    expect(key).toBe(`warden:stuck:w1:L1:${String(NOW)}`);
    expect(stop).toMatchObject({
      key,
      kind: 'stopped',
      by: 'warden',
      at: '2026-12-24T20:00:00.000Z',
      ferrets: [{ id: 'w1', name: 'Worker' }],
      sentence: 'Worker was stuck, so the Warden stopped it: it asked the same thing 9 times',
      canDo: ['start it again: fy resume w1'],
    });
    expect(StopSchema.safeParse(stop).success).toBe(true);
  });
  test('say it for a judge, for finished work (told once) and for a ferret that died and was not started again', () => {
    expect(ownStopOf({ ferret: 'w1', kind: 'judge', reason: 'looping' }, 'Worker', NOW).stop.sentence).toBe(
      "Worker was stopped on the judge's word: looping",
    );
    const finished = ownStopOf({ ferret: 'w1', kind: 'finished', reason: 'its review is in' }, 'Worker', NOW);
    expect(finished.stop).toMatchObject({ finished: true });
    expect(finished.key).toContain(':launch:');
    const died = ownStopOf(
      { ferret: 'w1', kind: 'died', reason: 'died because it ran out of memory', onceKey: 'death-1' },
      'Worker',
      NOW,
    );
    expect(died.stop.sentence).toBe('Worker died because it ran out of memory');
    // told again at the next look, it is the same point
    expect(died.key).toBe('warden:died:w1:death-1');
    expect(ownStopOf({ ferret: 'w1', kind: 'died', reason: 'x', onceKey: 'death-1' }, 'Worker', NOW + 60_000).key).toBe(
      died.key,
    );
  });
  test('say why a ferret that died was not started again, in words', () => {
    for (const code of [
      'hourly_cap',
      'breaker_open',
      'cooldown',
      'too_old',
      'held_too_long',
      'parent_stopped',
      'crash_repeat',
      'lease_held',
      'switched_off',
      'revive_off',
      'resume_not_allowed',
    ])
      expect(notRestartedWords({ code }).length).toBeGreaterThan(10);
    expect(notRestartedWords({ code: 'refused', reason: 'its folder is gone' })).toBe('its folder is gone');
    expect(notRestartedWords({ code: 'refused' })).toBe('the start was refused');
    expect(notRestartedWords({ code: 'something_new' })).toBe('the start was refused');
    const own = ownStopOf({ ferret: 'w1', kind: 'died', reason: 'x', canDo: ['look at it'] }, 'Worker', NOW);
    expect(own.stop.canDo).toEqual(['look at it']);
  });
  test('a death is a stop only where nobody starts it again by itself: one list, the revive service ownerFallback', () => {
    const left = (code: string, extra: object = {}) => ({
      cause: { kind: 'died', outcome: { status: 'left', why: { code } }, ...extra },
    });
    // 24 ferrets after a restart: the brake is open, the cap is hit, the machine is busy: no stop for any of them
    for (const code of ['breaker_open', 'hourly_cap', 'machine_busy', 'internet_down', 'too_old', 'held_too_long'])
      expect(diedNeedsDecision({ ...left(code), ownerFallback: false })).toBe(false);
    // one that really stays down is one stop
    expect(diedNeedsDecision(left('crash_repeat'))).toBe(true);
    expect(diedNeedsDecision(left('refused'))).toBe(true);
    // on purpose, unknown whether it runs, revived, or not a death: none
    expect(diedNeedsDecision(left('stopped'))).toBe(false);
    expect(diedNeedsDecision(left('crash_repeat', { doubt: 'start_unknown' }))).toBe(false);
    expect(diedNeedsDecision({ cause: { kind: 'died', outcome: { status: 'revived' } } })).toBe(false);
    expect(diedNeedsDecision({ cause: { kind: 'finished' } })).toBe(false);
  });
  test('are written before the act, with the callsign, or the id when the callsign cannot be read', async () => {
    const rig = ports();
    const key = await recordOwnStop(rig.own, { ferret: 'w1', kind: 'stuck', reason: 'stuck', launch: 'L1' });
    expect(key).toBe(`warden:stuck:w1:L1:${String(NOW)}`);
    expect(rig.reported[0]?.sentence).toContain('Worker was stuck');
    const unnamed = ports(null);
    await recordOwnStop(unnamed.own, { ferret: 'w1', kind: 'stuck', reason: 'stuck' });
    expect(unnamed.reported[0]?.sentence).toContain('w1 was stuck');
    const broken = ports();
    broken.own.nameOf = async () => {
      throw new Error('unreadable');
    };
    await recordOwnStop(broken.own, { ferret: 'w1', kind: 'stuck', reason: 'stuck' });
    expect(broken.reported[0]?.sentence).toContain('w1 was stuck');
  });
  test('are not written when the store cannot be written: the caller then does not act', async () => {
    const rig = ports('Worker', true);
    expect(await recordOwnStop(rig.own, { ferret: 'w1', kind: 'stuck', reason: 'stuck' })).toBeUndefined();
  });
  test('are settled as "did not happen" when the act did not take, and settling never throws', async () => {
    const rig = ports();
    await endOwnStop(rig.own, 'k');
    expect(rig.settled).toEqual([{ key: 'k', why: 'it did not happen' }]);
    rig.own.settle = async () => {
      throw new Error('store down');
    };
    await endOwnStop(rig.own, 'k');
  });
});
