import { describe, expect, it } from 'bun:test';
import type { AutoMoveSubject } from '../../daemon/lib/auto-move.ts';
import {
  loginsUsed,
  nearLimitWorkingPercentOf,
  WorkingMoves,
  type WorkingMovesPorts,
  workingNearSubjects,
} from '../../daemon/lib/auto-move-working.ts';
import { DEFAULT_WARDEN_CONFIG, type WardenConfig } from '../../daemon/lib/protocol.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';
import { credential, facts, runtime, tool } from '../support/pack.ts';

const NOW = Date.parse('2026-11-01T12:00:00.000Z');
const AHEAD = '2026-11-01T15:00:00.000Z';

const config = (nearLimitWorkingPercent = 98): WardenConfig => ({
  ...DEFAULT_WARDEN_CONFIG,
  autoMove: { ...DEFAULT_WARDEN_CONFIG.autoMove, enabled: true, nearLimitWorkingPercent },
});
const view = (id: string, turnState = 'working', status = 'running', more: object = {}): WardenSessionView =>
  ({
    config: { id, mode: 'auto', agent: 'claude-a-wrapper', harness: 'claude', model: 'exact-model', ...more },
    state: { status, turnState },
    hasLiveMonitor: true,
  }) as WardenSessionView;
const at = (fiveHour: number, weekly = 10) =>
  facts({
    runtimes: [runtime('claude-a')],
    credentials: [
      credential('claude-a-login', {
        usage: {
          fiveHour: { usedPercent: fiveHour, resetsAt: AHEAD },
          weekly: { usedPercent: weekly, resetsAt: AHEAD },
        },
      }),
    ],
    tools: [tool('claude', true)],
  });

describe('which working ferrets leave their login before the limit', () => {
  it('should be the ones at 98 percent of either window, and none at 97', () => {
    expect(nearLimitWorkingPercentOf({})).toBe(98);
    expect(workingNearSubjects([view('s1')], config(), at(97))).toEqual([]);
    expect(workingNearSubjects([view('s1')], config(), at(98))).toMatchObject([
      { id: 's1', working: true, near: { usedPercent: 98, window: '5h' } },
    ]);
    expect(workingNearSubjects([view('s1')], config(), at(10, 99))).toMatchObject([
      { near: { usedPercent: 99, window: 'week' } },
    ]);
  });

  it('should be none at 100 (off), with moving off, or for a ferret at rest, asked something, on a limit, ended or a Warden', () => {
    expect(workingNearSubjects([view('s1')], config(100), at(99))).toEqual([]);
    const off = { ...config(), autoMove: { ...config().autoMove, enabled: false } };
    expect(workingNearSubjects([view('s1')], off, at(99))).toEqual([]);
    const others = [
      view('rests', 'your-turn'),
      view('asked', 'needs-input'),
      view('cut', 'working', 'rate_limited'),
      view('ended', 'working', 'stopped'),
      view('warden', 'working', 'running', { wardenLineage: true }),
    ];
    expect(workingNearSubjects(others, config(), at(99))).toEqual([]);
  });

  it('should read the logins’ own list first: full in a window whose reset is ahead, or not known', () => {
    const login = (id: string, usedPercent: number, resetsAt?: string) => ({
      id,
      usage: { fiveHour: { usedPercent, resetsAt } },
    });
    const logins = [
      login('full', 98, AHEAD),
      login('no-reset', 98),
      login('room', 97, AHEAD),
      login('was-full', 100, '2026-11-01T11:00:00.000Z'),
      { id: 'key', usage: { provider: { windows: [{ label: 'key', usedPercent: 99 }] } } },
      { id: 'never-read' },
    ];
    expect([...loginsUsed(logins, 98, NOW)]).toEqual(['full', 'no-reset', 'key']);
  });
});

function rig(more: Partial<WorkingMovesPorts> = {}, breaks: Record<string, readonly boolean[]> = { s1: [true] }) {
  let now = NOW;
  const looked = new Map<string, number>();
  const tried: string[] = [];
  const log: string[] = [];
  const ports: WorkingMovesPorts = {
    config: async () => config(),
    fleet: async () => Object.keys(breaks).map(id => view(id)),
    runtimesAt: async () => [runtime('claude-a')],
    facts: async () => at(98),
    atBreak: async id => {
      const count = looked.get(id) ?? 0;
      looked.set(id, count + 1);
      return breaks[id]?.[Math.min(count, breaks[id].length - 1)] === true;
    },
    tryMove: async (subject: AutoMoveSubject) => {
      tried.push(subject.id);
      return 'moved';
    },
    begin: async () => void log.push('begin'),
    nowMs: () => now,
    sleep: async ms => {
      now += ms;
    },
    record: type => void log.push(type),
    ...more,
  };
  return { moves: new WorkingMoves(ports), tried, log, looked, spent: () => now - NOW };
}

describe('one round', () => {
  it('should wait for the break, a second at a time, and try the move there', async () => {
    const r = rig({}, { s1: [false, false, true] });
    await r.moves.round();
    expect(r.tried).toEqual(['s1']);
    expect(r.spent()).toBe(2_000);
    expect(r.log).toEqual(['begin']);
  });

  it('should end after twelve seconds without a break: the limit’s own rule has the ferret then, or the next round', async () => {
    const r = rig({}, { s1: [false] });
    await r.moves.round();
    expect(r.tried).toEqual([]);
    expect(r.spent()).toBe(12_000);
  });

  it('should try the next break when this one had passed, and leave alone until the next round one that stays', async () => {
    const answers = ['wait', 'moved'] as const;
    let count = 0;
    const passed = rig({ tryMove: async () => answers[count++] ?? 'stays' });
    await passed.moves.round();
    expect(count).toBe(2);
    let stays = 0;
    const full = rig({
      tryMove: async () => {
        stays += 1;
        return 'stays';
      },
    });
    await full.moves.round();
    expect(stays).toBe(1);
  });

  it('should not hold back one ferret for another that has no break, nor for one that cannot be read', async () => {
    const r = rig({}, { busy: [false], free: [true] });
    await r.moves.round();
    expect(r.tried).toEqual(['free']);
    const unread = rig({
      atBreak: async () => {
        throw new Error('unread');
      },
    });
    await unread.moves.round();
    expect(unread.tried).toEqual([]);
  });

  it('should ask nothing further when no login is that full, nobody works, or the rule is off', async () => {
    let read = 0;
    const count = async () => {
      read += 1;
      return at(98);
    };
    await rig({ runtimesAt: async () => [], facts: count }).moves.round();
    // A login can be full for days while ferrets work on others.
    await rig({ runtimesAt: async () => [runtime('claude-z')], facts: count }).moves.round();
    await rig({ fleet: async () => [view('s1', 'your-turn')], facts: count }).moves.round();
    await rig({ config: async () => config(100), facts: count }).moves.round();
    expect(read).toBe(0);
    const calm = rig({ facts: async () => at(97) });
    await calm.moves.round();
    expect(calm.log).toEqual([]);
  });

  it('should be one at a time, and say a read that failed instead of throwing', async () => {
    const gate = Promise.withResolvers<[]>();
    let asked = 0;
    const r = rig({
      runtimesAt: async () => {
        asked += 1;
        return await gate.promise;
      },
    });
    const first = r.moves.round();
    await r.moves.round();
    gate.resolve([]);
    await first;
    expect(asked).toBe(1);
    const broken = rig({
      facts: async () => {
        throw new Error('no facts');
      },
    });
    await broken.moves.round();
    expect(broken.log).toEqual(['fleet.warden_working_move_unread']);
  });
});
