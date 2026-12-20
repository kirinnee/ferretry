import { expect, test } from 'bun:test';
import { WardenStuckLadder, type StuckLadderPorts } from '../../daemon/lib/stuck-ladder.ts';
import type { WardenRuntimeState, InterruptEpisode } from '../../daemon/lib/state.ts';
import { DEFAULT_WARDEN_CONFIG } from '../../contract/wire.ts';
import type { WardenRestartResult } from '../../daemon/lib/remedy.ts';
const NOW = Date.parse('2026-12-20T01:00:00Z'),
  AT = new Date(NOW - 600000).toISOString();
const row: InterruptEpisode = {
  at: AT,
  episode: AT,
  launch: '%old',
  phase: 'pressed',
  pressedAt: AT,
  messaged: 'delivered',
};
function world() {
  const w = {
    state: { interrupted: { f: { ...row } } } as WardenRuntimeState,
    now: NOW,
    launch: '%old' as string | undefined,
    calls: [] as string[],
    lead: 'unsent' as 'unsent' | 'pending',
    told: [] as string[],
    present: true,
    holdAt: 0,
    gates: 0,
    door: { kind: 'restarted', launch: '%own', carried: true } as WardenRestartResult,
    throwDoor: false,
  };
  const ports: StuckLadderPorts = {
    remedies: {
      interrupt: async () => {
        w.calls.push('escape');
        return { pressed: true };
      },
      nudgeReceipt: async (_id, _text, key) => {
        w.calls.push(key ?? 'unkeyed');
        return { delivered: true };
      },
      stop: async () => {
        w.calls.push('stop');
      },
      restartIf: async (_id, _message, _origin, launch, confirm) => {
        expect(launch).toBe('%old');
        if (!(await confirm())) return { kind: 'refused', reason: 'held' };
        w.calls.push('restart');
        if (w.throwDoor) throw Error('unknown');
        if (w.door.kind === 'restarted') w.launch = w.door.launch;
        return w.door;
      },
    },
    gate: async (_id, _act, episode) => {
      w.gates++;
      return w.gates === w.holdAt ? 'held' : episode !== undefined && episode.launch !== w.launch ? 'moved' : undefined;
    },
    launch: async () => w.launch,
    ended: async () => 'live',
    present: async () => w.present,
    lead: async r => {
      w.told.push(r.causeKey);
      return w.lead;
    },
    journal: { record: () => {} },
    nowMs: () => w.now,
  };
  const write = async (state: WardenRuntimeState) => {
    w.state = state;
  };
  const run = async (kind: 'unanswered' | 'answered' | 'interrupt' | 'none' = 'unanswered', enabled = true) => {
    const p = await new WardenStuckLadder(ports).run(
      kind === 'none' ? [] : [{ sessionId: 'f', kind }],
      { ...DEFAULT_WARDEN_CONFIG, enabled },
      w.state,
      write,
    );
    w.state = p.state;
    return p;
  };
  return { w, ports, write, run };
}
test.each(['answered', 'new-launch', 'gone'] as const)(
  'an unknown restart keeps its lead word through %s until the outbox accepts it',
  async transition => {
    const { w, run } = world();
    w.throwDoor = true;
    await run();
    expect(w.calls).toEqual(['restart']);
    expect(w.state.interrupted!.f!.leadOwed).toBe('restart-unknown');
    if (transition === 'new-launch') w.launch = '%external';
    if (transition === 'gone') w.present = false;
    await run(transition === 'answered' ? 'answered' : 'none');
    expect(w.state.interrupted!.f!.told).toBeUndefined();
    expect(w.state.ladderRestarts!.f).toHaveLength(1);
    w.lead = 'pending';
    await run('none');
    await run('none');
    expect(w.calls).toEqual(['restart']);
    expect(w.told.every(key => key === w.told[0])).toBe(true);
    expect(w.state.interrupted?.f?.told ?? true).toBe(true);
    if (transition === 'gone') expect(w.state.ladderRestarts?.f).toBeUndefined();
  },
);
test.each(['stopped', 'unknown'] as const)(
  'a %s core result counts once and cannot claim replacement words',
  async kind => {
    const { w, run } = world();
    w.door = { kind, reason: 'core' };
    await run();
    w.now += 600000;
    await run();
    expect(w.calls).toEqual(['restart']);
    expect(w.state.interrupted!.f).toMatchObject({
      phase: 'restart-requested',
      leadOwed: kind === 'stopped' ? 'restart-stopped' : 'restart-unknown',
    });
    expect(w.state.ladderRestarts!.f).toHaveLength(1);
  },
);
test.each(['missing', 'same'] as const)('a returned %s launch cannot supply the restart proof', async kind => {
  const { w, run } = world();
  w.door = { kind: 'restarted', launch: kind === 'missing' ? '' : '%old', carried: true };
  await run();
  await run('none');
  expect(w.state.interrupted!.f!.phase).toBe('restart-requested');
  expect(w.state.interrupted!.f!.leadOwed).toBe('restart-unknown');
  expect(w.calls).toEqual(['restart']);
});
test('a successful own launch without onCarried owes a truthful message failure, never invented delivery', async () => {
  const { w, run } = world();
  w.door = { kind: 'restarted', launch: '%own', carried: false };
  await run();
  expect(w.state.interrupted!.f).toMatchObject({ launch: '%own', messaged: 'undelivered', leadOwed: 'words' });
  expect(w.calls).toEqual(['restart']);
});
test.each(['intended', 'restart-requested', 'stop-requested', 'stopped'] as const)(
  'a %s intent cannot lose its word when recovery occurs while disabled',
  async phase => {
    const { w, run } = world();
    w.state = { interrupted: { f: { ...row, phase } }, ladderRestarts: { f: [AT] } };
    await run('answered', false);
    expect(w.state.interrupted!.f!.closed).toBe(true);
    expect(w.state.interrupted!.f!.leadOwed).toBeDefined();
    expect(w.told).toEqual([]);
    w.lead = 'pending';
    await run('none');
    expect(w.state.interrupted!.f!.told).toBe(true);
    expect(w.calls).toEqual([]);
  },
);
test('a future retry and restart stamp is clamped and persisted once, so rollback cannot extend waits forever', async () => {
  const { w, run } = world();
  const future = new Date(NOW + 3600000).toISOString();
  w.state = {
    interrupted: { f: { ...row } },
    ladderRetries: { f: { count: 20, lastAtMs: NOW + 3600000 } },
    ladderRestarts: { f: [future, future, future] },
  };
  await run();
  expect(w.calls).toEqual([]);
  expect(w.state.ladderRetries!.f!.lastAtMs).toBe(NOW);
  expect(w.state.ladderRestarts!.f).toEqual(Array(3).fill(new Date(NOW).toISOString()));
  w.now += 300000;
  await run();
  expect(w.calls).toEqual(['stop']);
});
test.each([1, 2, 3])('restart gate %i refuses before effects and restores the unspent budget', async holdAt => {
  const { w, run } = world();
  w.holdAt = holdAt;
  await run();
  expect(w.calls).toEqual([]);
  expect(w.state.interrupted!.f!.phase).toBe('pressed');
  expect(w.state.ladderRestarts?.f ?? []).toEqual([]);
  expect(w.state.ladderRetries!.f!.count).toBe(1);
});
test('without the core door the ladder goes to the existing final stop; it never calls bare restart', async () => {
  const { w, ports, run } = world();
  delete ports.remedies.restartIf;
  await run();
  expect(w.calls).toEqual(['stop']);
  expect(w.state.ladderRestarts?.f).toBeUndefined();
  expect(w.state.interrupted!.f!.phase).toBe('stopped');
});
test('gone ferrets drop counts and retries only after an owed lead word is accepted; stopped ferrets retain budgets', async () => {
  const { w, run } = world();
  w.present = false;
  w.state = {
    interrupted: { f: { ...row, phase: 'intended' } },
    ladderRestarts: { f: [AT] },
    ladderRetries: { f: { count: 3, lastAtMs: NOW } },
  };
  await run('none');
  expect(w.state.ladderRestarts!.f).toHaveLength(1);
  w.lead = 'pending';
  await run('none');
  expect(w.state.ladderRestarts?.f).toBeUndefined();
  expect(w.state.ladderRetries?.f).toBeUndefined();
  w.present = true;
  w.state = { ladderRestarts: { f: [AT] } };
  await run('none');
  expect(w.state.ladderRestarts!.f).toHaveLength(1);
});
test('an unreadable presence lookup preserves a gone budget rather than granting new tries', async () => {
  const { w, ports, run } = world();
  w.state = { ladderRestarts: { f: [AT] } };
  ports.present = async () => {
    throw Error('read');
  };
  await run('none');
  expect(w.state.ladderRestarts!.f).toEqual([AT]);
});
test.each(['missing', 'moved', 'budget', 'paused', 'busy', 'absent', 'early', 'late', 'core'] as const)(
  'an investigation restart refuses %s and shares its budget with the quiet ladder',
  async refusal => {
    const { w, ports, write } = world();
    w.state = {};
    const ladder = new WardenStuckLadder(ports);
    const allowed = await ladder.restartReviewed('f', '%old', 'report', w.state, write);
    expect(allowed.act?.outcome).toBe('done');
    expect(allowed.state.ladderRestarts!.f).toHaveLength(1);
    expect(allowed.state.interrupted?.f).toBeUndefined();
    w.calls = [];
    w.launch = '%old';
    w.gates = 0;
    w.state = {};
    let expected: string | undefined = '%old';
    if (refusal === 'missing') expected = undefined;
    if (refusal === 'moved') expected = '%stale';
    if (refusal === 'budget') w.state = { ladderRestarts: { f: [AT, AT, AT] } };
    if (refusal === 'paused') w.state = { ladderRetries: { f: { count: 1, lastAtMs: NOW } } };
    if (refusal === 'busy') w.state = { interrupted: { f: { ...row } } };
    if (refusal === 'absent') delete ports.remedies.restartIf;
    if (refusal === 'early') w.holdAt = 1;
    if (refusal === 'late') w.holdAt = 2;
    if (refusal === 'core') w.holdAt = 3;
    const refused = await ladder.restartReviewed('f', expected, 'report', w.state, write);
    expect(refused.act?.outcome ?? 'held').not.toBe('done');
    expect(w.calls).toEqual([]);
    if (refusal === 'late' || refusal === 'core') expect(w.state.interrupted?.f).toBeUndefined();
  },
);
test('the investigation and the ladder spend one per-ferret rolling restart count', async () => {
  const { w, ports, write, run } = world();
  w.state = { ladderRestarts: { f: [AT, AT] } };
  await new WardenStuckLadder(ports).restartReviewed('f', '%old', undefined, w.state, write);
  expect(w.state.ladderRestarts!.f).toHaveLength(3);
  w.launch = '%old';
  w.state = { ...w.state, interrupted: { f: { ...row } } };
  await run();
  expect(w.calls).toEqual(['restart', 'stop']);
});

test('lead reports distinguish an unknown restart, stopped without replacement, and an unproven nudge', async () => {
  const { buildLeadReport } = await import('../../daemon/lib/lead-report.ts');
  const ferret = { id: 'f', name: 'ferret' };
  const unknown = buildLeadReport(ferret, { kind: 'unanswered', stopped: false, restart: 'unknown' });
  const stopped = buildLeadReport(ferret, { kind: 'unanswered', stopped: false, restart: 'stopped' });
  const note = buildLeadReport(ferret, { kind: 'unanswered', stopped: false, nudgeUnproven: true });
  expect(unknown.happened).toContain('will not repeat');
  expect(stopped.happened).toContain('no replacement launch');
  expect(note.happened).toContain('did not interrupt or stop');
});

test('a resume whose final pre-send gate is refused stays owed, retaining one Escape and one send id', async () => {
  const { w, run } = world();
  w.state = {};
  w.holdAt = 4;
  await run('interrupt');
  expect(w.calls).toEqual(['escape']);
  expect(w.state.interrupted?.f?.messaged).toBe('owed');
  w.holdAt = 0;
  w.now += 10000;
  await run('none');
  expect(w.calls).toHaveLength(2);
  expect(w.calls[1]).toStartWith('warden-resume:f:');
  expect(w.state.interrupted?.f?.messaged).toBe('delivered');
});
test('a crash before an undelivered word was reported retains that debt even through disabled recovery', async () => {
  const { w, run } = world();
  w.state = { interrupted: { f: { ...row, messaged: 'undelivered' } } };
  await run('answered', false);
  expect(w.state.interrupted?.f).toMatchObject({ closed: true, leadOwed: 'words' });
  w.lead = 'pending';
  await run('none');
  expect(w.state.interrupted?.f?.told).toBe(true);
});
test('a nudge-only episode survives unreadable launch reconciliation and is cleared only by a new launch', async () => {
  const { w, ports, run } = world();
  w.state = {
    ladderNudges: { f: { at: AT, launch: '%old', tries: 1, phase: 'sent', sendId: 'n', delivery: 'unknown' } },
  };
  ports.launch = async () => {
    throw Error('read');
  };
  await run('none');
  expect(w.state.ladderNudges?.f?.sendId).toBe('n');
  ports.launch = async () => '%external';
  await run('none');
  expect(w.state.ladderNudges?.f).toBeUndefined();
  expect(w.calls).toEqual([]);
});
test('monitor watches restore the durable nudge and latest action, excluding closed episodes', async () => {
  const { ladderWatches } = await import('../../daemon/lib/stuck-ladder-sweep.ts');
  const watches = ladderWatches({
    ladderNudges: {
      f: { at: AT, launch: '%old', tries: 1, phase: 'sent', sendId: 'n', delivery: 'unknown' },
      closed: { at: AT, launch: '%old', tries: 1, phase: 'sent', sendId: 'c', closed: true },
    },
    interrupted: { pressed: { ...row, lastActAt: AT }, closed: { ...row, closed: true } },
  });
  expect(watches.get('f')).toMatchObject({ at: AT, lastActAt: AT, nudge: { at: AT, delivery: 'unknown', tries: 1 } });
  expect(watches.get('pressed')).toMatchObject({ at: AT, lastActAt: AT, phase: 'pressed' });
  expect(watches.has('closed')).toBe(false);
});
