import { expect, test } from 'bun:test';
import { DEFAULT_WARDEN_CONFIG } from '../../contract/wire.ts';
import { WardenStuckLadder, type StuckLadderPorts } from '../../daemon/lib/stuck-ladder.ts';
import { parseWardenRuntimeState, type InterruptEpisode, type WardenRuntimeState } from '../../daemon/lib/state.ts';
const NOW = Date.parse('2026-12-20T01:00:00Z'),
  AT = new Date(NOW - 300000).toISOString();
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
    live: true,
    launch: '%old',
    cause: 'own-stop' as string | undefined,
    calls: [] as string[],
    during: [] as string[],
    told: [] as unknown[],
    checks: 0,
    refuseAt: 0,
    preflight: undefined as string | undefined,
    startRefused: false,
    startThrows: false,
    stopThrows: false,
  };
  const ports: StuckLadderPorts = {
    stopBaseline: async () => ({ count: 0, last: 'null' }),
    monotonicMs: () => w.now,
    remedies: {
      interrupt: async () => ({ pressed: true }),
      nudgeReceipt: async () => ({ delivered: true }),
      stop: async () => {
        throw Error('bare stop');
      },
    },
    gate: async (_id, _act, episode) => (episode?.launch === w.launch ? undefined : 'moved'),
    launch: async () => w.launch,

    present: async () => true,
    stop: async (_id, _reason, _episode, act) => {
      w.during.push(w.state.recoveryEpisodes!.f!.phase);
      if (act === 'restart') expect(w.state.recoveryRestarts!.f).toHaveLength(1);
      w.calls.push('stop');
      if (w.stopThrows) throw Error('stop unconfirmed');
      w.live = false;
      return true;
    },
    startCheck: async () => {
      w.checks++;
      return w.checks === w.refuseAt ? 'machine hold' : w.preflight;
    },
    stopped: async () =>
      w.live ? { state: 'live' } : { state: 'stopped', ...(w.cause === undefined ? {} : { cause: w.cause }) },
    start: async () => {
      w.during.push(w.state.recoveryEpisodes!.f!.phase);
      w.calls.push('resume');
      if (w.startThrows) throw Error('start uncertain');
      if (w.startRefused) return { kind: 'refused', reason: 'login refused after stop' };
      w.live = true;
      w.launch = '%new';
      return { kind: 'started' };
    },
    lead: async r => {
      w.told.push(r.cause);
      return 'pending';
    },
    journal: { record: () => {} },
    nowMs: () => w.now,
  };
  const run = async (kill = false) => {
    const pass = await new WardenStuckLadder(ports).run(
      w.state.recoveryEpisodes?.f?.phase === 'pressed' ? [{ sessionId: 'f', kind: 'unanswered' }] : [],
      { ...DEFAULT_WARDEN_CONFIG, mayActAlone: { ...DEFAULT_WARDEN_CONFIG.mayActAlone, restart: true, kill } },
      parseWardenRuntimeState(JSON.parse(JSON.stringify(w.state))),
      async s => {
        w.state = s;
      },
    );
    w.state = pass.state;
    return pass;
  };
  return { w, ports, run };
}
test.each([true, false])(
  'restart permission includes its stop with kill=%s; budget and both intents precede effects',
  async kill => {
    const { w, run } = world();
    const pass = await run(kill);
    expect(w.calls).toEqual(['stop', 'resume']);
    expect(w.during).toEqual(['restarting', 'resume-requested']);
    expect(w.state.recoveryEpisodes?.f).toBeUndefined();
    expect(pass.acts[0]).toMatchObject({ action: 'restart', outcome: 'done' });
  },
);
test.each([true, false])('exhausted restarts end in a plain stop only when kill=%s', async kill => {
  const { w, run } = world();
  w.state = { ...w.state, recoveryRestarts: { f: [AT, AT, AT] } };
  await run(kill);
  await run(kill);
  expect(w.calls).toEqual(kill ? ['stop'] : []);
  expect(w.told).toHaveLength(1);
  expect(w.state.recoveryRestarts!.f).toHaveLength(3);
});
test('an owner launch winning the ordinary resume closes recovery without claiming a restart or spending again', async () => {
  const { w, ports, run } = world();
  ports.start = async () => {
    w.calls.push('resume');
    w.live = true;
    w.launch = '%owner';
    return { kind: 'running' };
  };
  const pass = await run();
  await run();
  expect(w.calls).toEqual(['stop', 'resume']);
  expect(w.state.recoveryEpisodes?.f).toBeUndefined();
  expect(w.state.recoveryRestarts?.f).toHaveLength(1);
  expect(pass.acts).toEqual([]);
  expect(w.told).toEqual([]);
});
test.each(['machine hold', 'login unusable', 'folder absent', 'unreadable'] as const)(
  '%s before stop leaves the live ferret alone and tells the lead why once',
  async why => {
    const { w, ports, run } = world();
    w.preflight = why;
    if (why === 'unreadable')
      ports.startCheck = async () => {
        throw Error('read');
      };
    await run();
    await run();
    expect(w.calls).toEqual([]);
    expect(w.live).toBe(true);
    expect(w.told).toEqual([
      {
        kind: 'unanswered',
        stopped: false,
        restart: 'refused',
        restartWhy: why === 'unreadable' ? 'start prerequisites could not be read' : why,
      },
    ]);
    expect(w.state.recoveryRestarts?.f).toBeUndefined();
  },
);
test.each([2, 3])(
  'a start prerequisite changing at check %i leaves the confirmed stop, with no resume retry',
  async refuseAt => {
    const { w, run } = world();
    w.refuseAt = refuseAt;
    await run();
    await run();
    expect(w.calls).toEqual(['stop']);
    expect(w.live).toBe(false);
    expect(w.told).toEqual([{ kind: 'unanswered', stopped: false, restart: 'stopped', restartWhy: 'machine hold' }]);
  },
);
test.each(['refused', 'throw'] as const)(
  'an ordinary resume %s leaves stopped and tells one reason, never another attempt',
  async kind => {
    const { w, run } = world();
    w.startRefused = kind === 'refused';
    w.startThrows = kind === 'throw';
    await run();
    w.now += 600000;
    await run();
    expect(w.calls).toEqual(['stop', 'resume']);
    expect(w.live).toBe(false);
    expect(w.told).toEqual([
      {
        kind: 'unanswered',
        stopped: false,
        restart: kind === 'refused' ? 'stopped' : 'unknown',
        restartWhy:
          kind === 'refused' ? 'Resume refused: login refused after stop' : 'Resume result unknown: start uncertain',
      },
    ]);
    expect(w.state.recoveryRestarts!.f).toHaveLength(1);
  },
);
test('a conditional stop throw stays uncertain, spends one budget and never starts', async () => {
  const { w, run } = world();
  w.stopThrows = true;
  await run();
  await run();
  expect(w.calls).toEqual(['stop']);
  expect(w.state.recoveryRestarts!.f).toHaveLength(1);
  expect(w.told).toHaveLength(1);
  expect(w.told[0]).toMatchObject({ restart: 'unknown', restartWhy: 'stop unconfirmed' });
});
test.each(['unreadable', 'missing-cause', 'owner-stop', 'owner-start'] as const)(
  '%s after our stop prevents any replacement start',
  async kind => {
    const { w, ports, run } = world();
    let reads = 0;
    ports.stopped = async () => {
      reads++;
      if (kind === 'unreadable') throw Error('read');
      if (kind === 'owner-start') return { state: 'live' };
      return {
        state: 'stopped',
        ...(kind === 'missing-cause' ? {} : { cause: reads === 1 ? 'own-stop' : 'owner-stop' }),
      };
    };
    await run();
    await run();
    expect(w.calls).toEqual(['stop']);
    expect(w.state.recoveryRestarts!.f).toHaveLength(1);
    expect(w.told).toHaveLength(kind === 'owner-start' ? 0 : 1);
  },
);
test.each([0, 599999, 600000])(
  'saved restarting step aged %i ms recovers once within ten minutes under the spent budget',
  async age => {
    const { w, run } = world();
    w.live = false;
    w.state = {
      recoveryEpisodes: {
        f: { ...row, phase: 'restarting', stopCause: 'own-stop', restartAt: new Date(NOW - age).toISOString() },
      },
      recoveryRestarts: { f: [AT] },
    };
    await run();
    await run();
    expect(w.calls).toEqual(age < 600000 ? ['resume'] : []);
    expect(w.told).toHaveLength(age < 600000 ? 0 : 1);
    expect(w.state.recoveryRestarts!.f).toHaveLength(1);
  },
);
test.each(['resume-requested'] as const)('a crash in %s cannot repeat its uncertain effect', async phase => {
  const { w, run } = world();
  w.live = false;
  w.state = {
    recoveryEpisodes: { f: { ...row, phase, stopCause: 'own-stop', restartAt: AT } },
    recoveryRestarts: { f: [AT] },
  };
  await run();
  await run();
  expect(w.calls).toEqual([]);
  expect(w.told).toHaveLength(1);
  expect(w.told[0]).toMatchObject({ restart: 'unknown' });
});
test('live again ends a saved restarting step without any resume or lead debt', async () => {
  const { w, run } = world();
  w.state = {
    recoveryEpisodes: { f: { ...row, phase: 'restarting', restartAt: AT, stopCause: 'own-stop' } },
    recoveryRestarts: { f: [AT] },
  };
  await run();
  expect(w.calls).toEqual([]);
  expect(w.state.recoveryEpisodes?.f).toBeUndefined();
  expect(w.told).toEqual([]);
});
test.each(['phase', 'launch'] as const)('a current recovery row missing %s fails closed', field => {
  const damaged: Record<string, unknown> = { ...row };
  delete damaged[field];
  expect(() => parseWardenRuntimeState({ recoveryEpisodes: { f: damaged } })).toThrow(
    'recovery section recoveryEpisodes',
  );
});
test.each(['live', 'unknown'] as const)(
  'an uncertain start whose later state is %s is reported as unknown, never stopped or retried',
  async state => {
    const { w, ports, run } = world();
    w.startThrows = true;
    const stopped = ports.stopped;
    ports.stopped = async (id, row) => (w.calls.includes('resume') ? { state } : await stopped(id, row));
    await run();
    await run();
    expect(w.calls).toEqual(['stop', 'resume']);
    expect(w.state.recoveryRestarts?.f).toHaveLength(1);
    expect(w.told).toEqual([
      { kind: 'unanswered', stopped: false, restart: 'unknown', restartWhy: 'Resume result unknown: start uncertain' },
    ]);
  },
);
