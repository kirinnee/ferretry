import { expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import feature from '../../daemon/features/065-fix-ladder.feature.ts';
import { createWardenRemedies } from '../../daemon/remedies.ts';
import { DEFAULT_WARDEN_CONFIG } from '../../contract/wire.ts';
import type { WardenStuckLadder } from '../../daemon/lib/stuck-ladder.ts';
import type { WardenRuntimeState } from '../../daemon/lib/state.ts';
import { wardenAsks } from '../support/asks.ts';
const NOW = Date.parse('2026-12-20T01:00:00Z');
const iso = (at: number) => new Date(at).toISOString();
function world() {
  const w = {
    now: NOW,
    generation: 1,
    run: 'current',
    calls: [] as string[],
    changeBeforeResume: false,
    stoppedFolderReads: 0,
    changeAtFolderRead: 1,
    state: {} as WardenRuntimeState,
    held: false,
    compactions: 0,
    holdAtCompaction: 0,
    stopIfCalls: 0,
    skipCause: false,
    looks: 0,
    moveOnLook: 0,
    keyOnlyCalls: 0,
  };
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f'), mode: 'auto', state: 'working', runtime: 'rt' });
  ferrets.handle = async () => '%0' as never;
  ferrets.setPrompt(ferretId('f'), { turnState: 'working' });
  Object.assign(ferrets, {
    harness: async () => ({
      observe: async () => ({ ok: true, value: { alive: true, dead: false, activeWork: true, promptReady: false } }),
      form: {
        keyOnly: async (_key: string, only: { launch: string; confirm: () => Promise<boolean> }) => {
          w.keyOnlyCalls++;
          if (only.launch !== '%0' || !(await only.confirm()))
            return { ok: false, error: { refused: 'confirmation_declined', reason: 'moved' } };
          w.calls.push('Escape');
          return { ok: true, value: undefined };
        },
      },
    }),
  });
  const proof = () => JSON.stringify([w.run, w.generation, '%0']);
  const launches = {
    pane: (key: string) => {
      try {
        return JSON.parse(key)[2] as string;
      } catch {
        return undefined;
      }
    },
    same: (_id: string, key: string) => key === proof(),
  };
  const asks = wardenAsks().asks,
    conversation = fakeConversation();
  const root = createWardenRemedies({
    ferrets,
    conversation,
    asks,
    nowMs: () => w.now,
    launchKey: async () => proof(),
    acted: () => {},
  } as never);
  const late = {
    stuckLadder: undefined as WardenStuckLadder | undefined,
    liveness: {
      launchedSince: () => false,
      isCompacting: () => {
        w.compactions++;
        if (w.compactions === w.holdAtCompaction) w.held = true;
        return false;
      },
      freshLife: () => undefined,
    },
    takeSample: async () => {
      w.looks++;
      if (w.looks === w.moveOnLook) {
        await Promise.resolve();
        w.generation++;
      }
      return {};
    },
    facts: {
      facts: async () => ({
        now: iso(w.now),
        tools: [],
        unlaunchable: {},
        runtimes: [
          {
            name: 'rt',
            wrapper: 'rt',
            harness: 'claude-code',
            credential: { id: 'login' },
            launch: { available: true },
            modelSet: { source: 'test' },
          },
        ],
        credentials: [{ id: 'login', status: { word: 'ready' }, usage: { fiveHour: {}, weekly: {} } }],
      }),
    },
    leadTeller: {
      tell: async () => {
        w.calls.push('lead');
        return 'pending';
      },
    },
  };
  ferrets.workFolder = async () => {
    if ((await ferrets.get(ferretId('f')))?.state === 'stopped') w.stoppedFolderReads++;
    if (w.changeBeforeResume && w.stoppedFolderReads === w.changeAtFolderRead) {
      w.generation++;
      w.changeBeforeResume = false;
    }
    return { folder: '/work' };
  };
  const stop = async () => {
    w.calls.push('stop');
    const old = await ferrets.get(ferretId('f'));
    ferrets.add({ ...old!, state: 'stopped' });
    if (!w.skipCause)
      ferrets.setCauses(ferretId('f'), {
        kind: 'read',
        causes: [{ at: iso(w.now) as never, act: 'stop', actor: { kind: 'warden' }, bootId: 'test' }],
      });
  };
  feature.register({
    host: { monotonicMs: () => w.now - NOW },
    kernel: { loop: { machineHold: () => ({ holdStarts: false, shedOptional: false }) }, log: { info: () => {} } },
    ferrets,
    asks,
    nowMs: () => w.now,
    remedies: root.remedies,
    launchKey: async () => await root.remedies.handle!('f'),
    launches,
    fleetNow: async () => [{ config: { id: 'f', mode: 'auto' }, state: { status: 'running', turnState: 'working' } }],
    ladderHeld: async () => (w.held ? 'held' : undefined),
    boundedHold: async (p: Promise<unknown>) => await p,
    currentConfig: async () => DEFAULT_WARDEN_CONFIG,
    stopIf: async (_id: string, launch: string, _reason: string, confirm: () => Promise<boolean>) => {
      w.stopIfCalls++;
      expect(launch).toBe('%0');
      if (!(await confirm())) return 'declined';
      await stop();
      return 'stopped';
    },
    startStopped: async () => {
      w.calls.push('resume');
      return { kind: 'started' };
    },
    acted: () => {},
    late,
  } as never);
  const write = async (state: WardenRuntimeState) => {
    w.state = state;
  };
  return { w, root, late, write, stop, ferrets, conversation };
}
test('A: a report judged for %0 cannot stop a newly announced launch that reuses %0', async () => {
  const { w, root, late, write } = world();
  const judged = await root.remedies.handle!('f');
  w.generation++;
  w.now++;
  const pass = await late.stuckLadder!.restartReviewed('f', judged, undefined, w.state, write);
  w.state = pass.state;
  expect(w.calls.filter(call => call === 'stop' || call === 'resume')).toEqual([]);
});
test.each([1, 2])(
  'A: a changed launch count in start prerequisite read %s prevents the ordinary resume',
  async read => {
    const { w, root, late, write } = world();
    const judged = await root.remedies.handle!('f');
    w.changeBeforeResume = true;
    w.changeAtFolderRead = read;
    const pass = await late.stuckLadder!.restartReviewed('f', judged, undefined, w.state, write);
    w.state = pass.state;
    expect(w.calls.filter(call => call === 'stop')).toHaveLength(1);
    expect(w.calls.filter(call => call === 'resume')).toEqual([]);
  },
);
test('A: a stopped intent from an earlier daemon run is dropped without a resume or budget reset', async () => {
  const { w, root, late, write, stop } = world();
  const judged = await root.remedies.handle!('f');
  await stop();
  w.calls = [];
  w.state = {
    recoveryEpisodes: {
      f: { at: iso(w.now), episode: iso(w.now), launch: judged!, phase: 'restarting', restartAt: iso(w.now) },
    },
    recoveryRestarts: { f: [iso(w.now)] },
  };
  w.run = 'next';
  const pass = await late.stuckLadder!.run([], DEFAULT_WARDEN_CONFIG, w.state, write);
  w.state = pass.state;
  expect(w.calls.filter(call => call === 'resume')).toEqual([]);
  expect(w.state.recoveryRestarts?.f).toHaveLength(1);
});
test('B: a hold that begins after the prior gate is read again before stopIf is even called', async () => {
  const { w, root, late, write } = world();
  const judged = await root.remedies.handle!('f');
  w.holdAtCompaction = 4;
  await late.stuckLadder!.restartReviewed('f', judged, undefined, w.state, write);
  expect(w.stopIfCalls).toBe(0);
  expect(w.calls.filter(call => call === 'stop' || call === 'resume')).toEqual([]);
});

test('A: the real launch counter rejects recycled panes, in-flight announcements and earlier daemon identities', async () => {
  const { LadderLaunches } = await import('../../daemon/lib/fix-ladder-launch.ts');
  const launches = new LadderLaunches();
  const first = await launches.capture('f', async () => '%0');
  expect(launches.same('f', first!)).toBe(true);
  expect(launches.pane(first!)).toBe('%0');
  launches.launched('f');
  expect(launches.same('f', first!)).toBe(false);
  const second = await launches.capture('f', async () => '%0');
  expect(second).not.toBe(first);
  expect(
    await launches.capture('f', async () => {
      launches.launched('f');
      return '%0';
    }),
  ).toBeUndefined();
  const third = await launches.capture('f', async () => '%0');
  expect(launches.same('f', third!)).toBe(true);
  const nextDaemon = new LadderLaunches();
  await nextDaemon.capture('f', async () => '%0');
  expect(nextDaemon.same('f', third!)).toBe(false);
  expect(await launches.capture('unknown', async () => undefined)).toBeUndefined();
  for (const key of ['%0', '{}', '[]', '["run",0,"%0"]', '["run",1,""]']) {
    expect(launches.pane(key)).toBeUndefined();
    expect(launches.same('f', key)).toBe(false);
  }
});
test('A: dropping ended ferrets bounds identity memory without reusing an earlier counter', async () => {
  const { LadderLaunches } = await import('../../daemon/lib/fix-ladder-launch.ts');
  const launches = new LadderLaunches();
  const old = await launches.capture('ended', async () => '%0'),
    other = await launches.capture('live', async () => '%1');
  launches.retain(['live']);
  expect(launches.same('ended', old!)).toBe(false);
  expect(launches.same('live', other!)).toBe(true);
  launches.launched('ended');
  const fresh = await launches.capture('ended', async () => '%0');
  expect(fresh).not.toBe(old);
  expect(launches.same('ended', fresh!)).toBe(true);
});

test.each(['changed', 'unknown'] as const)(
  'A: a queued reflex judgment whose launch is %s cannot nudge a different launch',
  async kind => {
    const { runReflex } = await import('../../daemon/lib/stuck-ladder-sweep.ts');
    const { w, root, late, write } = world();
    const judged = kind === 'unknown' ? undefined : await root.remedies.handle!('f');
    w.generation++;
    w.now++;
    const result = await runReflex(
      {
        config: { read: async () => DEFAULT_WARDEN_CONFIG },
        state: { read: async () => w.state, write },
        journal: { record: () => {} },
        remedies: root.remedies,
        ladder: late.stuckLadder,
        nowMs: () => w.now,
      } as never,
      state => state,
      [
        {
          sessionId: 'f',
          kind: 'nudge',
          launch: judged,
          assessment: { verdict: 'nudge', quietSeconds: 1000, strongQuietSeconds: 1000 },
        },
      ],
    );
    expect(result.nudges).toEqual([]);
    expect(w.state.recoveryNotes?.f).toBeUndefined();
  },
);

test('R3: polling a present stopped ferret retains its judged identity; only a gone ferret loses it', async () => {
  const { createWardenShared } = await import('../../daemon/features/shared.ts');
  const { fakeKernel } = await import('../support/kernel.ts');
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f'), state: 'working', mode: 'auto' });
  ferrets.handle = async () => '%0' as never;
  const shared = createWardenShared({
    kernel: fakeKernel().kernel,
    ferrets,
    conversation: fakeConversation(),
    asks: wardenAsks().asks,
    usage: () => undefined,
    board: () => undefined,
  });
  const judged = await shared.launchKey('f');
  ferrets.add({ id: ferretId('f'), state: 'stopped', mode: 'auto' });
  await shared.fleetNow();
  expect(shared.launches.same('f', judged!)).toBe(true);
  ferrets.list = async () => [];
  await shared.fleetNow();
  expect(shared.launches.same('f', judged!)).toBe(false);
});

test.each(['acknowledgement', 'saved-intent', 'final-stop'] as const)(
  'R3: an older Warden stop cannot authorize a resume after %s',
  async phase => {
    const { w, root, late, write, ferrets } = world();
    const judged = await root.remedies.handle!('f');
    const old = {
      at: iso(w.now - 10000) as never,
      act: 'stop' as const,
      actor: { kind: 'warden' as const },
      bootId: 'old-stop',
    };
    ferrets.setCauses(ferretId('f'), { kind: 'read', causes: [old] });
    w.skipCause = true;
    if (phase === 'saved-intent') {
      ferrets.add({ id: ferretId('f'), state: 'stopped', mode: 'auto', runtime: 'rt' });
      w.state = {
        recoveryEpisodes: {
          f: {
            at: iso(w.now),
            episode: iso(w.now),
            launch: judged!,
            phase: 'restarting',
            restartAt: iso(w.now),
            stopBefore: { count: 1, last: JSON.stringify(old) },
          } as never,
        },
        recoveryRestarts: { f: [iso(w.now)] },
      };
      w.state = (await late.stuckLadder!.run([], DEFAULT_WARDEN_CONFIG, w.state, write)).state;
    } else if (phase === 'final-stop') {
      w.state = {
        recoveryEpisodes: {
          f: { at: iso(w.now), episode: iso(w.now), launch: judged!, phase: 'pressed', messaged: 'delivered' },
        },
      };
      w.state = (
        await late.stuckLadder!.run(
          [{ sessionId: 'f', kind: 'unanswered', launch: judged }],
          {
            ...DEFAULT_WARDEN_CONFIG,
            mayActAlone: { ...DEFAULT_WARDEN_CONFIG.mayActAlone, restart: false, kill: true },
          },
          w.state,
          write,
        )
      ).state;
    } else w.state = (await late.stuckLadder!.restartReviewed('f', judged, undefined, w.state, write)).state;
    expect(w.calls.filter(call => call === 'resume')).toEqual([]);
    const row = w.state.recoveryEpisodes?.f;
    expect(row === undefined || row.closed === true).toBe(true);
  },
);

test.each([
  ['unavailable', 'restart'],
  ['damaged', 'restart'],
  ['unavailable', 'stop'],
  ['damaged', 'stop'],
] as const)('R3: an %s pre-intent cause ledger refuses %s before it can happen', async (kind, act) => {
  const { w, root, late, write, ferrets } = world();
  const read = ferrets.causes.bind(ferrets);
  ferrets.causes = async id =>
    (await ferrets.get(id))?.state === 'working'
      ? kind === 'damaged'
        ? { kind: 'damaged', causes: [], unreadable: 1 }
        : { kind: 'unavailable' }
      : await read(id);
  const judged = await root.remedies.handle!('f');
  if (act === 'restart') await late.stuckLadder!.restartReviewed('f', judged, undefined, w.state, write);
  else {
    w.state = {
      recoveryEpisodes: {
        f: { at: iso(w.now), episode: iso(w.now), launch: judged!, phase: 'pressed', messaged: 'delivered' },
      },
    };
    await late.stuckLadder!.run(
      [{ sessionId: 'f', kind: 'unanswered', launch: judged }],
      { ...DEFAULT_WARDEN_CONFIG, mayActAlone: { ...DEFAULT_WARDEN_CONFIG.mayActAlone, restart: false, kill: true } },
      w.state,
      write,
    );
  }
  expect(w.calls.filter(call => call === 'stop' || call === 'resume')).toEqual([]);
});

test('R3 key: a relaunch during the final evidence await receives no Escape', async () => {
  const { w, root, late, write, conversation } = world();
  conversation.interrupt = async () => {
    w.calls.push('Escape');
    return { ok: true, value: { pressed: true } };
  };
  const judged = await root.remedies.handle!('f');
  w.moveOnLook = 2;
  await late.stuckLadder!.run(
    [{ sessionId: 'f', kind: 'interrupt', launch: judged }],
    DEFAULT_WARDEN_CONFIG,
    w.state,
    write,
  );
  expect(w.calls.filter(call => call === 'Escape')).toEqual([]);
  expect(w.keyOnlyCalls).toBe(0);
});
