import { expect, test } from 'bun:test';
import { WardenStuckLadder, type StuckLadderPorts } from '../../daemon/lib/stuck-ladder.ts';
import type { WardenRuntimeState, InterruptEpisode } from '../../daemon/lib/state.ts';
import { DEFAULT_WARDEN_CONFIG } from '../../contract/wire.ts';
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
    state: { recoveryEpisodes: { f: { ...row } } } as WardenRuntimeState,
    now: NOW,
    launch: '%old' as string | undefined,
    calls: [] as string[],
    lead: 'unsent' as 'unsent' | 'pending',
    told: [] as string[],
    present: true,
    holdAt: 0,
    gates: 0,
    throwDoor: false,
    throwLead: false,
  };
  const ports: StuckLadderPorts = {
    stopBaseline: async () => ({ count: 0, last: 'null' }),
    monotonicMs: () => w.now,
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
    },
    startCheck: async () => undefined,
    stopped: async () => ({ state: 'stopped', cause: 'own-stop' }),
    stop: async (_id, _reason, episode, act) => {
      if ((await ports.gate('f', act, episode)) !== undefined) return false;
      if (act === 'stop') await ports.remedies.stop('f', 'stop');
      return true;
    },
    start: async () => {
      w.calls.push('restart');
      if (w.throwDoor) throw Error('unknown');
      w.launch = '%own';
      return { kind: 'started' };
    },
    gate: async (_id, _act, episode) => {
      w.gates++;
      return w.gates === w.holdAt ? 'held' : episode !== undefined && episode.launch !== w.launch ? 'moved' : undefined;
    },
    launch: async () => w.launch,

    present: async () => w.present,
    lead: async r => {
      if (w.throwLead) throw Error('outbox unavailable');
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
test('an accepted closed debt frees the next nudge episode without resetting the per-ferret restart budget', async () => {
  const { w, ports, write, run } = world();
  w.throwDoor = true;
  await run();
  await run('answered');
  expect(w.state.recoveryEpisodes?.f?.closed).toBe(true);
  w.lead = 'pending';
  await run('none');
  expect(w.state.recoveryEpisodes?.f).toBeUndefined();
  expect(w.state.recoveryRestarts?.f).toHaveLength(1);
  const next = await new WardenStuckLadder(ports).nudge('f', w.state, write);
  expect(next.receipt?.delivered).toBe(true);
  expect(next.state.recoveryNotes?.f?.tries).toBe(1);
  expect(next.state.recoveryRestarts?.f).toHaveLength(1);
});
test.each(['answered', 'new-launch', 'gone'] as const)(
  'an unknown restart keeps its lead word through %s until the outbox accepts it',
  async transition => {
    const { w, run } = world();
    w.throwDoor = true;
    await run();
    expect(w.calls).toEqual(['restart']);
    expect(w.state.recoveryEpisodes!.f!.leadOwed).toBe('restart-unknown');
    if (transition === 'new-launch') w.launch = '%external';
    if (transition === 'gone') w.present = false;
    await run(transition === 'answered' ? 'answered' : 'none');
    expect(w.state.recoveryEpisodes!.f!.told).toBeUndefined();
    expect(w.state.recoveryRestarts!.f).toHaveLength(1);
    w.lead = 'pending';
    await run('none');
    await run('none');
    expect(w.calls).toEqual(['restart']);
    expect(w.told.every(key => key === w.told[0])).toBe(true);
    expect(w.state.recoveryEpisodes?.f?.told ?? true).toBe(true);
    if (transition === 'gone') expect(w.state.recoveryRestarts?.f).toBeUndefined();
  },
);
test.each(['intended', 'resume-requested', 'stop-requested', 'stopped'] as const)(
  'a %s intent cannot lose its word when recovery occurs while disabled',
  async phase => {
    const { w, run } = world();
    w.state = {
      recoveryEpisodes: { f: { ...row, phase, restartAt: AT, stopCause: 'own-stop' } },
      recoveryRestarts: { f: [AT] },
    };
    await run('answered', false);
    expect(w.state.recoveryEpisodes!.f!.closed).toBe(true);
    expect(w.state.recoveryEpisodes!.f!.leadOwed).toBeDefined();
    expect(w.told).toEqual([]);
    w.lead = 'pending';
    await run('none');
    expect(w.state.recoveryEpisodes?.f).toBeUndefined();
    expect(w.told).toHaveLength(1);
    expect(w.calls).toEqual([]);
  },
);
test('a future retry and restart stamp is clamped and persisted once, so rollback cannot extend waits forever', async () => {
  const { w, run } = world();
  const future = new Date(NOW + 3600000).toISOString();
  w.state = {
    recoveryEpisodes: { f: { ...row } },
    recoveryDelays: { f: { count: 20, lastAtMs: NOW + 3600000 } },
    recoveryRestarts: { f: [future, future, future] },
  };
  await run();
  expect(w.calls).toEqual([]);
  expect(w.state.recoveryDelays!.f!.lastAtMs).toBe(NOW);
  expect(w.state.recoveryRestarts!.f).toEqual(Array(3).fill(new Date(NOW).toISOString()));
  w.now += 300000;
  await run();
  expect(w.calls).toEqual(['stop']);
});
test.each([1, 2, 3])('restart gate %i refuses before effects and restores the unspent budget', async holdAt => {
  const { w, run } = world();
  w.holdAt = holdAt;
  await run();
  expect(w.calls).toEqual([]);
  expect(w.state.recoveryEpisodes!.f!.phase).toBe('pressed');
  expect(w.state.recoveryRestarts?.f ?? []).toEqual([]);
  expect(w.state.recoveryDelays!.f!.count).toBe(1);
});
test('gone ferrets drop counts and retries only after an owed lead word is accepted; stopped ferrets retain budgets', async () => {
  const { w, run } = world();
  w.present = false;
  w.state = {
    recoveryEpisodes: { f: { ...row, phase: 'intended' } },
    recoveryRestarts: { f: [AT] },
    recoveryDelays: { f: { count: 3, lastAtMs: NOW } },
  };
  await run('none');
  expect(w.state.recoveryRestarts!.f).toHaveLength(1);
  w.lead = 'pending';
  await run('none');
  expect(w.state.recoveryRestarts?.f).toBeUndefined();
  expect(w.state.recoveryDelays?.f).toBeUndefined();
  w.present = true;
  w.state = { recoveryRestarts: { f: [AT] } };
  await run('none');
  expect(w.state.recoveryRestarts!.f).toHaveLength(1);
});
test('an unreadable presence lookup preserves a gone budget rather than granting new tries', async () => {
  const { w, ports, run } = world();
  w.state = { recoveryRestarts: { f: [AT] } };
  ports.present = async () => {
    throw Error('read');
  };
  await run('none');
  expect(w.state.recoveryRestarts!.f).toEqual([AT]);
});
test.each(['missing', 'moved', 'budget', 'paused', 'busy', 'early', 'late', 'core'] as const)(
  'an investigation restart refuses %s and shares its budget with the quiet ladder',
  async refusal => {
    const { w, ports, write } = world();
    w.state = {};
    const ladder = new WardenStuckLadder(ports);
    const allowed = await ladder.restartReviewed('f', '%old', 'report', w.state, write);
    expect(allowed.act?.outcome).toBe('done');
    expect(allowed.state.recoveryRestarts!.f).toHaveLength(1);
    expect(allowed.state.recoveryEpisodes?.f).toBeUndefined();
    w.calls = [];
    w.launch = '%old';
    w.gates = 0;
    w.state = {};
    let expected: string | undefined = '%old';
    if (refusal === 'missing') expected = undefined;
    if (refusal === 'moved') expected = '%stale';
    if (refusal === 'budget') w.state = { recoveryRestarts: { f: [AT, AT, AT] } };
    if (refusal === 'paused') w.state = { recoveryDelays: { f: { count: 1, lastAtMs: NOW } } };
    if (refusal === 'busy') w.state = { recoveryEpisodes: { f: { ...row } } };
    if (refusal === 'early') w.holdAt = 1;
    if (refusal === 'late') w.holdAt = 2;
    if (refusal === 'core') w.holdAt = 3;
    const refused = await ladder.restartReviewed('f', expected, 'report', w.state, write);
    expect(refused.act?.outcome ?? 'held').not.toBe('done');
    expect(w.calls).toEqual([]);
    if (refusal === 'late' || refusal === 'core') expect(w.state.recoveryEpisodes?.f).toBeUndefined();
  },
);
test('the investigation and the ladder spend one per-ferret rolling restart count', async () => {
  const { w, ports, write, run } = world();
  w.state = { recoveryRestarts: { f: [AT, AT] } };
  await new WardenStuckLadder(ports).restartReviewed('f', '%old', undefined, w.state, write);
  expect(w.state.recoveryRestarts!.f).toHaveLength(3);
  w.launch = '%old';
  w.state = { ...w.state, recoveryEpisodes: { f: { ...row } } };
  await run();
  expect(w.calls).toEqual(['restart', 'stop']);
});

test('lead reports distinguish an unknown restart, stopped without replacement, and an unproven nudge', async () => {
  const { buildLeadReport } = await import('../../daemon/lib/lead-report.ts');
  const ferret = { id: 'f', name: 'ferret' };
  const unknown = buildLeadReport(ferret, { kind: 'unanswered', stopped: false, restart: 'unknown' });
  const stopped = buildLeadReport(ferret, { kind: 'unanswered', stopped: false, restart: 'stopped' });
  const note = buildLeadReport(ferret, { kind: 'unanswered', stopped: false, nudgeUnproven: true });
  const refused = buildLeadReport(ferret, {
    kind: 'unanswered',
    stopped: false,
    restart: 'refused',
    restartWhy: 'the work folder is missing',
  });
  expect(unknown.happened).toContain('will not repeat');
  expect(stopped.happened).toContain('could not be started again');
  expect(note.happened).toContain('did not interrupt or stop');
  expect(refused.happened).toContain('did not restart ferret');
  expect(refused.why).toBe('the work folder is missing');
});

test('a crash before an undelivered word was reported retains that debt even through disabled recovery', async () => {
  const { w, run } = world();
  w.state = { recoveryEpisodes: { f: { ...row, messaged: 'undelivered' } } };
  await run('answered', false);
  expect(w.state.recoveryEpisodes?.f).toMatchObject({ closed: true, leadOwed: 'words' });
  w.lead = 'pending';
  await run('none');
  expect(w.state.recoveryEpisodes?.f).toBeUndefined();
  expect(w.told).toHaveLength(1);
});
test('a nudge-only episode survives unreadable launch reconciliation and is cleared only by a new launch', async () => {
  const { w, ports, run } = world();
  w.state = {
    recoveryNotes: {
      f: { lastAt: AT, at: AT, launch: '%old', tries: 1, phase: 'sent', sendId: 'n', delivery: 'unknown' },
    },
  };
  ports.launch = async () => {
    throw Error('read');
  };
  await run('none');
  expect(w.state.recoveryNotes?.f?.sendId).toBe('n');
  ports.launch = async () => '%external';
  await run('none');
  expect(w.state.recoveryNotes?.f).toBeUndefined();
  expect(w.calls).toEqual([]);
});
test('monitor watches restore the durable nudge and latest action, excluding closed episodes', async () => {
  const { ladderWatches } = await import('../../daemon/lib/stuck-ladder-sweep.ts');
  const watches = ladderWatches({
    recoveryNotes: {
      f: { lastAt: AT, at: AT, launch: '%old', tries: 1, phase: 'sent', sendId: 'n', delivery: 'unknown' },
      closed: {
        lastAt: AT,
        delivery: 'unknown',
        at: AT,
        launch: '%old',
        tries: 1,
        phase: 'sent',
        sendId: 'c',
        closed: true,
      },
    },
    recoveryEpisodes: { pressed: { ...row, lastActAt: AT }, closed: { ...row, closed: true } },
  });
  expect(watches.get('f')).toMatchObject({ at: AT, lastActAt: AT, nudge: { at: AT, delivery: 'unknown', tries: 1 } });
  expect(watches.get('pressed')).toMatchObject({ at: AT, lastActAt: AT, phase: 'pressed' });
  expect(watches.has('closed')).toBe(false);
});

test('a future recovery deadline is clamped and saved once rather than renewed at every look', async () => {
  const { w, run } = world();
  const future = new Date(NOW + 3600000).toISOString();
  w.state = {
    recoveryEpisodes: { f: { ...row, phase: 'resume-requested', restartAt: future, stopCause: 'own-stop' } },
    recoveryRestarts: { f: [future] },
  };
  await run('none', false);
  const clamped = new Date(NOW).toISOString();
  expect(w.state.recoveryEpisodes?.f?.restartAt).toBe(clamped);
  expect(w.state.recoveryRestarts?.f).toEqual([clamped]);
  w.now += 5000;
  await run('none', false);
  expect(w.state.recoveryEpisodes?.f?.restartAt).toBe(clamped);
  expect(w.calls).toEqual([]);
});
test('a throwing lead outbox keeps its word and budget until acceptance, then permits recovery cleanup', async () => {
  const { w, run } = world();
  w.throwLead = true;
  w.throwDoor = true;
  await run();
  expect(w.state.recoveryEpisodes?.f?.leadOwed).toBe('restart-unknown');
  expect(w.state.recoveryEpisodes?.f?.told).toBeUndefined();
  expect(w.state.recoveryRestarts?.f).toHaveLength(1);
  w.throwLead = false;
  w.lead = 'pending';
  await run('answered');
  await run('none');
  expect(w.state.recoveryEpisodes?.f).toBeUndefined();
  expect(w.told).toHaveLength(1);
  expect(w.state.recoveryRestarts?.f).toHaveLength(1);
});
