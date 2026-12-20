import { expect, test } from 'bun:test';
import { DEFAULT_WARDEN_CONFIG, type WardenConfig } from '../../contract/wire.ts';
import { WardenStuckLadder, type StuckLadderPorts, type LadderAct } from '../../daemon/lib/stuck-ladder.ts';
import { parseWardenRuntimeState, type InterruptEpisode, type WardenRuntimeState } from '../../daemon/lib/state.ts';
import type { LadderEvent } from '../../daemon/lib/liveness-monitor.ts';

const NOW = Date.parse('2026-12-20T01:00:00Z');
const AT = new Date(NOW - 900000).toISOString();
const pressed: InterruptEpisode = {
  at: AT,
  episode: AT,
  launch: 'L1',
  phase: 'pressed',
  pressedAt: AT,
  messaged: 'delivered',
};
function world() {
  const w = {
    state: { interrupted: { f: { ...pressed } } } as WardenRuntimeState,
    now: NOW,
    launch: 'L1' as string | undefined,
    acts: [] as string[],
    told: [] as string[],
    gates: [] as LadderAct[],
    gate: (_act: LadderAct, _n: number) => undefined as string | undefined,
    fail: 'none' as 'none' | 'error' | 'string',
    key: true,
    conditional: false,
    lead: true,
    ended: 'live' as 'live' | 'ended' | 'unknown',
  };
  const ports: StuckLadderPorts = {
    remedies: {
      interrupt: async () => {
        w.acts.push('interrupt');
        return { pressed: w.key };
      },
      nudgeReceipt: async () => ({ delivered: true }),
      stop: async () => {
        w.acts.push('stop');
        w.ended = 'ended';
      },
      restart: async () => {
        w.acts.push('restart');
        if (w.fail === 'error') throw new Error('no start');
        if (w.fail === 'string') throw 'no start';
        w.launch = `L${Number(w.launch!.slice(1)) + 1}`;
      },
    },
    gate: async (_id, act) => {
      w.gates.push(act);
      return w.gate(act, w.gates.filter(a => a === act).length);
    },
    launch: async () => w.launch,
    ended: async () => w.ended,
    lead: async r => {
      w.told.push(r.causeKey);
      return w.lead ? 'lead' : 'unsent';
    },
    journal: { record: () => {} },
    nowMs: () => w.now,
  };
  const write = async (s: WardenRuntimeState) => {
    w.state = s;
  };
  const run = async (
    events: readonly LadderEvent[] = [{ sessionId: 'f', kind: 'unanswered' }],
    config: WardenConfig = DEFAULT_WARDEN_CONFIG,
  ) => {
    const ladder = new WardenStuckLadder({
      ...ports,
      ...(w.conditional
        ? {
            stop: async () => {
              w.acts.push('conditional-stop');
            },
          }
        : {}),
    });
    const result = await ladder.run(
      events,
      config,
      parseWardenRuntimeState(JSON.parse(JSON.stringify(w.state))),
      write,
    );
    w.state = result.state;
    return result;
  };
  return { w, ports, write, run };
}

test('three rolling restarts survive daemon replacement, then one stop and one word close the episode', async () => {
  const { w, run } = world();
  for (let n = 0; n < 4; n++) {
    await run();
    w.now += 300000;
  }
  expect(w.acts).toEqual(['restart', 'restart', 'restart', 'stop']);
  expect(w.state.ladderRestarts?.f).toHaveLength(3);
  expect(w.told).toHaveLength(1);
  await run();
  expect(w.acts).toHaveLength(4);
  expect(w.told).toHaveLength(1);
});
test('a new episode cannot borrow a fresh rolling restart budget', async () => {
  const { w, run } = world();
  w.state = { ...w.state, ladderRestarts: { f: [AT, AT, AT] } };
  await run([{ sessionId: 'f', kind: 'answered' }]);
  w.state = { ...w.state, interrupted: { f: { ...pressed, at: new Date(NOW).toISOString() } } };
  await run();
  expect(w.acts).toEqual(['stop']);
  expect(w.state.ladderRestarts?.f).toHaveLength(3);
});
test('another ferret has its own restart budget and expired stamps leave the rolling window', async () => {
  const { w, run } = world();
  w.state = { ...w.state, ladderRestarts: { other: [AT, AT, AT], f: [new Date(NOW - 1800000).toISOString()] } };
  await run();
  expect(w.acts).toEqual(['restart']);
  expect(w.state.ladderRestarts?.f).toHaveLength(1);
  expect(w.state.ladderRestarts?.other).toHaveLength(3);
});
test.each(['early', 'late'] as const)('a %s live-gate refusal cannot restart a ferret', async kind => {
  const { w, run } = world();
  w.gate = (act, n) => (act === 'restart' && n === (kind === 'early' ? 1 : 2) ? 'owner holds it' : undefined);
  const pass = await run();
  expect(w.acts).toEqual([]);
  expect(pass.acts[0]?.outcome).toBe('held');
  expect(w.state.interrupted?.f?.phase).toBe('pressed');
  expect(w.state.ladderRestarts?.f?.length ?? 0).toBe(kind === 'early' ? 0 : 1);
});
test.each(['error', 'string'] as const)(
  'a restart %s is counted before its call and retries after a durable wait',
  async kind => {
    const { w, run } = world();
    w.fail = kind;
    await run();
    await run();
    expect(w.acts).toEqual(['restart']);
    expect(w.state.ladderRestarts?.f).toHaveLength(1);
    w.now += 10000;
    await run();
    expect(w.acts).toHaveLength(2);
    expect(w.state.ladderRestarts?.f).toHaveLength(2);
  },
);
test('an ambiguous restart is never repeated and the lead is told once even after daemon replacement', async () => {
  const { w, run } = world();
  w.state = {
    interrupted: { f: { ...pressed, phase: 'restart-requested', restartAt: AT } },
    ladderRestarts: { f: [AT] },
  };
  await run([]);
  await run([]);
  expect(w.acts).toEqual([]);
  expect(w.told).toHaveLength(1);
  expect(w.state.interrupted?.f?.told).toBe(true);
});
test('a pending restart with an unreadable launch does nothing; a confirmed new launch gets a fresh observation window', async () => {
  const { w, run } = world();
  w.state = {
    interrupted: { f: { ...pressed, phase: 'restart-requested', restartAt: AT } },
    ladderRestarts: { f: [AT] },
  };
  w.launch = undefined;
  await run([]);
  expect(w.told).toEqual([]);
  w.launch = 'L2';
  await run([]);
  expect(w.state.interrupted?.f).toMatchObject({
    launch: 'L2',
    at: new Date(NOW).toISOString(),
    pressedAt: new Date(NOW).toISOString(),
    phase: 'pressed',
    episode: AT,
    messaged: 'delivered',
  });
  expect(w.acts).toEqual([]);
});
test('turning Warden off while a restart is pending sends no word and performs no act', async () => {
  const { w, run } = world();
  w.state = { interrupted: { f: { ...pressed, phase: 'restart-requested' } } };
  await run([], { ...DEFAULT_WARDEN_CONFIG, enabled: false });
  expect(w.state.interrupted?.f?.phase).toBe('restart-requested');
  expect(w.told).toEqual([]);
  expect(w.acts).toEqual([]);
});
test('one resume is the full episode budget even when Escape was not confirmed', async () => {
  const { w, run } = world();
  w.state = {};
  w.key = false;
  const event = [{ sessionId: 'f', kind: 'interrupt' }] as const;
  await run(event);
  w.now += 10000;
  await run(event);
  expect(w.acts).toEqual(['interrupt']);
  expect(w.told).toHaveLength(1);
  expect(w.state.interrupted?.f?.attempts).toBe(1);
});
test('retry waits grow durably, and ten quiet minutes reset only the wait, never the rolling restart count', async () => {
  const { w, run } = world();
  w.gate = () => 'held';
  await run();
  expect(w.state.ladderRetries?.f?.count).toBe(1);
  w.now += 10000;
  await run();
  expect(w.state.ladderRetries?.f?.count).toBe(2);
  w.now += 10000;
  await run();
  expect(w.gates).toHaveLength(2);
  w.now += 600000;
  await run();
  expect(w.state.ladderRetries?.f?.count).toBe(1);
});
test('an answer ends its nudge episode and retry count while preserving restart stamps', async () => {
  const { w, run } = world();
  w.state = {
    ...w.state,
    ladderNudges: { f: { at: AT, launch: 'L1', tries: 1, phase: 'sent', sendId: 'n', delivered: true } },
    ladderRetries: { f: { count: 3, lastAtMs: NOW } },
    ladderRestarts: { f: [AT] },
  };
  await run([{ sessionId: 'f', kind: 'answered' }]);
  expect(w.state.ladderNudges?.f).toBeUndefined();
  expect(w.state.ladderRetries?.f).toBeUndefined();
  expect(w.state.ladderRestarts?.f).toEqual([AT]);
});
test('the last stop uses the supplied conditional stop and the same episode', async () => {
  const { w, run } = world();
  w.conditional = true;
  w.state = { ...w.state, ladderRestarts: { f: [AT, AT, AT] } };
  await run();
  expect(w.acts).toEqual(['conditional-stop']);
  expect(w.told).toHaveLength(1);
  expect(w.told[0]).toBe(`unanswered:${AT}`);
});
test('disabling restarts and stops leaves one word to the lead', async () => {
  const { w, run } = world();
  const config = {
    ...DEFAULT_WARDEN_CONFIG,
    mayActAlone: { ...DEFAULT_WARDEN_CONFIG.mayActAlone, restart: false, kill: false },
  };
  await run(undefined, config);
  await run(undefined, config);
  expect(w.acts).toEqual([]);
  expect(w.told).toHaveLength(1);
  expect(w.told[0]).toBe(`unanswered:${AT}`);
});

test.each(['restart-launch', 'episode-launch', 'first-launch', 'stop-ended', 'gate', 'lead'] as const)(
  '%s read failure preserves budgets and performs no action',
  async kind => {
    const { w, ports } = world();
    w.state = { interrupted: { f: { ...pressed } }, ladderRestarts: { f: [AT, AT, AT] } };
    if (kind === 'restart-launch')
      w.state = { ...w.state, interrupted: { f: { ...pressed, phase: 'restart-requested' } } };
    if (kind === 'stop-ended') w.state = { ...w.state, interrupted: { f: { ...pressed, phase: 'stop-requested' } } };
    if (kind === 'lead') w.state = { ...w.state, interrupted: { f: { ...pressed, phase: 'stopped' } } };
    if (kind === 'first-launch') w.state = {};
    if (kind.endsWith('launch'))
      ports.launch = async () => {
        throw new Error('launch unreadable');
      };
    if (kind === 'stop-ended')
      ports.ended = async () => {
        throw new Error('end unreadable');
      };
    if (kind === 'gate')
      ports.gate = async () => {
        throw new Error('gate unreadable');
      };
    const ladder = new WardenStuckLadder({
      ...ports,
      ...(kind === 'lead'
        ? {
            lead: async () => {
              throw new Error('lead unreadable');
            },
          }
        : {}),
    });
    const events =
      kind === 'first-launch'
        ? [{ sessionId: 'f', kind: 'interrupt' as const }]
        : kind === 'gate'
          ? [{ sessionId: 'f', kind: 'unanswered' as const }]
          : [];
    const pass = await ladder.run(
      events,
      DEFAULT_WARDEN_CONFIG,
      parseWardenRuntimeState(JSON.parse(JSON.stringify(w.state))),
      async next => {
        w.state = next;
      },
    );
    expect(w.acts).toEqual([]);
    if (kind === 'first-launch' || kind === 'gate') expect(pass.state.ladderRetries?.f?.count).toBe(1);
    else expect(pass.state.ladderRestarts?.f).toEqual([AT, AT, AT]);
    if (kind === 'lead') expect(pass.state.interrupted?.f?.told).toBeUndefined();
  },
);
