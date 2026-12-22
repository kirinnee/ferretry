import { describe, expect, test } from 'bun:test';
import {
  BUS_ERROR_SENTENCES,
  BUS_PROTOCOL,
  type BusCloseCode,
  type BusRequestId,
  type ProcessState,
} from '../../../contract/bus/index.ts';
import { BusEngine, FramedTransport } from '../../../bus/index.ts';
import { PARKED_RETRY_MS, backoffMs } from '../../../host/hosted/lib/budget.ts';
import { CHILD_EXIT, runHostedChild } from '../../../host/hosted/lib/child.ts';
import { decodeLaunched, encodeLaunched, HOSTED_ENVIRONMENT } from '../../../host/hosted/lib/launch.ts';
import { closedPeer } from '../../../host/hosted/lib/closed-peer.ts';
import { endOf, HostedSupervisor } from '../../../host/hosted/lib/supervisor.ts';
import { fixedClock, type DrivenClock } from '../../../testing/clock.ts';
import { BUILD, clockAt, FakeSpawn, INSTANCE, OWNER, planFor, settle, TAILS, type Started } from './rig.ts';

/** A well-behaved hosted process: the real process end, on the same driven clock, exiting with its own code. */
function wellBehaved(clock: DrivenClock, said: string[] = []): (started: Started) => void {
  return started => {
    void runHostedChild({
      identity: started.plan.env[HOSTED_ENVIRONMENT],
      link: started.link,
      clock,
      say: line => said.push(line),
    }).then(code => started.exit(code));
  };
}

function supervise(clock: DrivenClock, spawn: FakeSpawn): HostedSupervisor {
  return new HostedSupervisor({
    kind: TAILS,
    owner: OWNER,
    instance: INSTANCE,
    build: BUILD,
    clock,
    spawn,
    planFor,
    declaration: () => ({ hostMethods: ['state.read'] }),
  });
}

const states = (supervisor: HostedSupervisor): ProcessState => supervisor.status().state;

/** Moves the clock in beat-sized steps so every timer runs in order, the way a second does. */
async function run(clock: DrivenClock, ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= 500) {
    await clock.advance(Math.min(500, left));
    await settle(2);
  }
}

describe('a hosted process that behaves', () => {
  test('is welcomed, stays up while it beats, and answers `closed` to a request only when it is not up', async () => {
    // Arrange
    const clock = clockAt();
    const spawn = new FakeSpawn(wellBehaved(clock));
    const supervisor = supervise(clock, spawn);

    // Act
    const before = await supervisor
      .peer({ caller: OWNER, principal: { kind: 'owner' } })
      .call('1' as BusRequestId, 'x' as never, 0 as never);
    await supervisor.start();
    await settle();
    await run(clock, 30_000);

    // Assert
    expect(before).toEqual({ ok: false, error: { code: 'closed', sentence: BUS_ERROR_SENTENCES.closed } });
    expect(spawn.starts).toHaveLength(1);
    expect(states(supervisor)).toBe('up');
    const status = supervisor.status();
    expect(status.identity.kind).toBe(TAILS.kind);
    expect(status.identity.epoch).toBeGreaterThan(0);
    expect(status.budget.crashes).toBe(0);
    expect(status.lastExit).toBeUndefined();
    expect(spawn.starts[0]?.killed()).toBe(false);
  });

  test('a start of a process that is already up changes nothing', async () => {
    const clock = clockAt();
    const spawn = new FakeSpawn(wellBehaved(clock));
    const supervisor = supervise(clock, spawn);
    await supervisor.start();
    await settle();
    await supervisor.start();
    expect(spawn.starts).toHaveLength(1);
  });

  test('a stop drains it, ends it and is never counted', async () => {
    const clock = clockAt();
    const spawn = new FakeSpawn(wellBehaved(clock));
    const supervisor = supervise(clock, spawn);
    await supervisor.start();
    await settle();

    await supervisor.stop();

    expect(states(supervisor)).toBe('stopped');
    expect(supervisor.status().lastExit?.counted).toBe(false);
    expect(supervisor.status().budget.crashes).toBe(0);
    expect(spawn.starts).toHaveLength(1);
    await run(clock, 60_000);
    expect(spawn.starts).toHaveLength(1);
  });

  test('a stop of one that never answers the drain ends it when the drain runs out', async () => {
    const clock = clockAt();
    const spawn = new FakeSpawn(started => {
      // Says hello, then ignores everything: a hung process.
      const engine = new BusEngine({
        side: 'process',
        transport: new FramedTransport(started.link, 1024 * 1024),
        clock,
        hello: { t: 'hello', protocol: BUS_PROTOCOL, ...helloIdentity(started) },
      });
      engine.start();
    });
    const supervisor = supervise(clock, spawn);
    await supervisor.start();
    await settle();
    const stopping = supervisor.stop();
    await settle();
    await run(clock, 5_000);
    await stopping;
    expect(states(supervisor)).toBe('stopped');
    expect(spawn.starts[0]?.killed()).toBe(true);
    expect(supervisor.status().lastExit?.counted).toBe(false);
  });

  test('a stop of one that was never started, or that is parked, leaves it where it was', async () => {
    const clock = clockAt();
    const supervisor = supervise(clock, new FakeSpawn(wellBehaved(clock)));
    await supervisor.stop();
    expect(states(supervisor)).toBe('stopped');
  });
});

function helloIdentity(started: Started) {
  const decoded = decodeLaunched(started.plan.env[HOSTED_ENVIRONMENT]);
  if (!decoded.ok) throw new Error(decoded.sentence);
  return { build: decoded.launched.build, identity: decoded.launched.identity };
}

describe('a hosted process that fails', () => {
  test('an exit nobody asked for is a crash, restarted after the backoff with a larger epoch, once the old one is gone', async () => {
    const clock = clockAt();
    const spawn = new FakeSpawn(started => {
      if (spawn.starts.length === 1) {
        void settle(2).then(() => started.exit(1));
        return;
      }
      wellBehaved(clock)(started);
    });
    const supervisor = supervise(clock, spawn);

    await supervisor.start();
    await settle(8);

    expect(states(supervisor)).toBe('restarting');
    expect(supervisor.status().lastExit).toMatchObject({ code: 1, counted: true });
    await run(clock, backoffMs(1) - 1);
    expect(spawn.starts).toHaveLength(1);
    await run(clock, 1);
    await settle();
    expect(spawn.starts).toHaveLength(2);
    expect(states(supervisor)).toBe('up');
    const epochs = spawn.starts.map(started => helloIdentity(started).identity.epoch);
    expect(epochs[1]).toBeGreaterThan(epochs[0] as number);
  });

  test('a parked process is tried again by itself after its rest, for as long as it takes; a stop while it rests ends that', async () => {
    const clock = clockAt();
    let healthy = false;
    const spawn = new FakeSpawn(started => {
      if (healthy) wellBehaved(clock)(started);
      else void settle(2).then(() => started.exit(64));
    });
    const supervisor = supervise(clock, spawn);
    const untilParked = async (): Promise<void> => {
      for (let crash = 0; crash < 3; crash += 1) {
        await settle(8);
        await run(clock, backoffMs(crash + 1));
      }
      await settle(8);
    };

    await supervisor.start();
    await untilParked();
    expect(states(supervisor)).toBe('parked');
    expect(supervisor.status().lastExit?.sentence).toContain('refused to start (64)');
    await clock.advance(PARKED_RETRY_MS);
    await untilParked();
    expect(states(supervisor)).toBe('parked');
    expect(spawn.starts).toHaveLength(6);

    healthy = true;
    await clock.advance(PARKED_RETRY_MS);
    await settle(8);
    expect(states(supervisor)).toBe('up');
    expect(supervisor.status().budget.crashes).toBe(0);

    healthy = false;
    spawn.starts.at(-1)?.exit(1);
    await untilParked();
    expect(states(supervisor)).toBe('parked');
    const starts = spawn.starts.length;
    await supervisor.stop();
    await clock.advance(2 * PARKED_RETRY_MS);
    await settle(8);
    expect(spawn.starts).toHaveLength(starts);
  });

  test('three crashes in ten minutes park it: nothing restarts it while it rests, every request answers `parked`, and an owner start clears the slate', async () => {
    const clock = clockAt();
    const spawn = new FakeSpawn(started => {
      if (spawn.starts.length <= 3) void settle(2).then(() => started.exit(2));
      else wellBehaved(clock)(started);
    });
    const supervisor = supervise(clock, spawn);

    await supervisor.start();
    for (let crash = 0; crash < 3; crash += 1) {
      await settle(8);
      await run(clock, backoffMs(crash + 1));
    }
    await settle(8);

    expect(states(supervisor)).toBe('parked');
    expect(spawn.starts).toHaveLength(3);
    await run(clock, 120_000);
    expect(spawn.starts).toHaveLength(3);
    const parked = await supervisor
      .peer({ caller: OWNER, principal: { kind: 'owner' } })
      .call('1' as BusRequestId, 'x' as never, 0 as never);
    expect(parked).toEqual({ ok: false, error: { code: 'parked', sentence: BUS_ERROR_SENTENCES.parked } });
    await supervisor.stop();
    expect(states(supervisor)).toBe('parked');

    await supervisor.start();
    await settle();
    expect(states(supervisor)).toBe('up');
    expect(supervisor.status().budget.crashes).toBe(0);
  });

  test('a program that cannot be started is a crash too, so it parks instead of looping for ever', async () => {
    const clock = clockAt();
    const spawn = new FakeSpawn(wellBehaved(clock));
    const supervisor = supervise(clock, spawn);
    spawn.failNext = true;

    await supervisor.start();
    await settle();

    expect(states(supervisor)).toBe('restarting');
    expect(supervisor.status().lastExit).toMatchObject({ code: 'not-started', counted: true });
    await run(clock, backoffMs(1));
    await settle();
    expect(states(supervisor)).toBe('up');
  });

  test('a process that stops beating is ended and counted: missed beats, then a restart', async () => {
    const clock = clockAt();
    const frozen = fixedClock();
    const spawn = new FakeSpawn(started => {
      // The process end runs on a clock that never moves: it says hello and then never beats.
      if (spawn.starts.length === 1) wellBehaved(frozen)(started);
      else wellBehaved(clock)(started);
    });
    const supervisor = supervise(clock, spawn);
    await supervisor.start();
    await settle();
    await run(clock, TAILS.heartbeat.heartbeatMs * (TAILS.heartbeat.missedBeats + 2));
    expect(supervisor.status().lastExit).toMatchObject({ code: 'missed-beats', counted: true });
    expect(spawn.starts[0]?.killed()).toBe(true);
  });

  test('a process that never says hello is ended when the hello time runs out', async () => {
    const clock = clockAt();
    const spawn = new FakeSpawn(() => undefined);
    const supervisor = supervise(clock, spawn);
    await supervisor.start();
    await run(clock, 5_000);
    await settle();
    expect(supervisor.status().lastExit).toMatchObject({ code: 'missed-beats', counted: true });
  });

  test('a process that says it is unwell is counted as a crash and restarted', async () => {
    const clock = clockAt();
    const spawn = new FakeSpawn(started => {
      if (spawn.starts.length > 1) return wellBehaved(clock)(started);
      const engine = new BusEngine({
        side: 'process',
        transport: new FramedTransport(started.link, 1024 * 1024),
        clock,
        hello: { t: 'hello', protocol: BUS_PROTOCOL, ...helloIdentity(started) },
      });
      engine.start();
      void engine.ready.then(() => engine.unwell('a private sentence'));
    });
    const supervisor = supervise(clock, spawn);
    await supervisor.start();
    await settle(10);
    expect(supervisor.status().lastExit).toMatchObject({ code: 'unwell', counted: true });
    expect(JSON.stringify(supervisor.status())).not.toContain('private');
  });

  test('a hello from another build is refused, ended and counted', async () => {
    const clock = clockAt();
    const said: string[] = [];
    const spawn = new FakeSpawn(started => {
      const decoded = decodeLaunched(started.plan.env[HOSTED_ENVIRONMENT]);
      if (!decoded.ok) throw new Error('no identity');
      const tampered = encodeLaunched({ ...decoded.launched, build: 'c'.repeat(64) as typeof BUILD });
      wellBehaved(clock, said)({ ...started, plan: { ...started.plan, env: { [HOSTED_ENVIRONMENT]: tampered } } });
    });
    const supervisor = supervise(clock, spawn);
    await supervisor.start();
    await settle(10);
    expect(supervisor.status().lastExit).toMatchObject({ code: 'refused', counted: true });
    expect(said).toHaveLength(1);
    expect(states(supervisor)).toBe('restarting');
  });

  test('a pipe that closes first waits for the exit that follows, and says that code', async () => {
    const clock = clockAt();
    const spawn = new FakeSpawn(started => {
      started.link.close();
      void settle(6).then(() => started.exit(9));
    });
    const supervisor = supervise(clock, spawn);
    await supervisor.start();
    await settle(12);
    expect(supervisor.status().lastExit).toMatchObject({ code: 9, counted: true });
  });

  test('a stop while a restart is waiting cancels the restart', async () => {
    const clock = clockAt();
    const spawn = new FakeSpawn(started => void settle(2).then(() => started.exit(1)));
    const supervisor = supervise(clock, spawn);
    await supervisor.start();
    await settle(8);
    expect(states(supervisor)).toBe('restarting');
    await supervisor.stop();
    await run(clock, 60_000);
    expect(states(supervisor)).toBe('stopped');
    expect(spawn.starts).toHaveLength(1);
  });
});

describe('what a closed bus means for the budget', () => {
  const codes: readonly BusCloseCode[] = [
    'ended',
    'too-large',
    'malformed',
    'refused',
    'missed-beats',
    'drained',
    'overflow',
  ];

  test('each close code has one meaning, and `overflow` counts', () => {
    expect(codes.map(code => endOf(code, false, false))).toEqual([
      undefined,
      { cause: 'broke-the-wire' },
      { cause: 'broke-the-wire' },
      { cause: 'refused' },
      { cause: 'missed-beats' },
      { cause: 'asked' },
      { cause: 'overflow' },
    ]);
  });

  test('a stop on request wins over any code, and `unwell` wins over the rest', () => {
    expect(endOf('missed-beats', true, true)).toEqual({ cause: 'asked' });
    expect(endOf('ended', false, true)).toEqual({ cause: 'unwell' });
  });
});

describe('the process end of a hosted process', () => {
  test('without the daemon’s identity it does not start, and says why', async () => {
    const said: string[] = [];
    const clock = clockAt();
    const code = await runHostedChild({
      identity: undefined,
      link: (await import('./rig.ts')).linkPair()[0],
      clock,
      say: l => said.push(l),
    });
    expect(code).toBe(CHILD_EXIT.notStarted);
    expect(said[0]).toContain('started by the daemon');
  });

  test('a bus that ends any way but a drain is a failed exit and is said', async () => {
    const clock = clockAt();
    const said: string[] = [];
    const spawn = new FakeSpawn(started => {
      void runHostedChild({
        identity: started.plan.env[HOSTED_ENVIRONMENT],
        link: started.link,
        clock,
        say: line => said.push(line),
      }).then(code => {
        said.push(`exit ${code}`);
        started.exit(code);
      });
    });
    const supervisor = supervise(clock, spawn);
    await supervisor.start();
    await settle();
    spawn.starts[0]?.link.close();
    await settle(10);
    expect(said.at(-1)).toBe(`exit ${CHILD_EXIT.busClosed}`);
    expect(said.join(' ')).toContain('closed the connection');
  });
});

describe('asking a hosted process', () => {
  test('a request to one that is up reaches it; its own answer is a value, never `closed`', async () => {
    const clock = clockAt();
    const supervisor = supervise(clock, new FakeSpawn(wellBehaved(clock)));
    await supervisor.start();
    await settle();

    const answer = await supervisor
      .peer({ caller: OWNER, principal: { kind: 'owner' } })
      .call('1' as BusRequestId, 'nothing' as never, 0 as never);

    expect(answer.ok).toBe(false);
    expect(answer.ok ? '' : answer.error.code).not.toBe('closed');
  });

  test('a process that is not up answers every call, event subscription and stream with `closed` at once', async () => {
    const events: unknown[] = [];
    const peer = closedPeer();
    peer.cancel('1' as BusRequestId);
    peer.onEvent('x' as never, () => undefined)();
    peer.open('t' as never, 'none', event => events.push(event))();
    expect(events).toEqual([{ kind: 'end', error: { code: 'closed', sentence: BUS_ERROR_SENTENCES.closed } }]);
  });
});

/** A process end that says hello, then asks the host for each method in turn and keeps the answers. */
function callsHost(
  clock: DrivenClock,
  methods: readonly string[],
  answers: Record<string, unknown>,
): (s: Started) => void {
  return started => {
    const engine = new BusEngine({
      side: 'process',
      transport: new FramedTransport(started.link, 1024 * 1024),
      clock,
      hello: { t: 'hello', protocol: BUS_PROTOCOL, ...helloIdentity(started) },
    });
    engine.start();
    void engine.ready.then(async () => {
      for (const method of methods)
        answers[method] = await engine
          .peer({ caller: OWNER })
          .call(`call-${method}` as BusRequestId, method as never, {} as never);
    });
  };
}

describe('what the owner did not grant is refused, whatever the host registered', () => {
  const ran: string[] = [];
  const methods = {
    fetch: { effect: 'none' as const },
    'state.read': { effect: 'none' as const },
    custom: { effect: 'none' as const },
  };
  const handlers = Object.fromEntries(
    Object.keys(methods).map(name => [name, async () => ({ ok: true as const, value: (ran.push(name), null) })]),
  );

  test('a method outside the granted list answers `not-granted` and its handler never runs; a granted one runs', async () => {
    // Arrange
    ran.length = 0;
    const clock = clockAt();
    const answers: Record<string, unknown> = {};
    const spawn = new FakeSpawn(callsHost(clock, ['fetch', 'state.read', 'custom'], answers));
    const supervisor = new HostedSupervisor({
      kind: TAILS,
      owner: OWNER,
      instance: INSTANCE,
      build: BUILD,
      clock,
      spawn,
      planFor,
      declaration: () => ({ hostMethods: ['state.read'] }),
      methods,
      handlers,
    });

    // Act
    await supervisor.start();
    await settle(12);

    // Assert
    expect(answers.fetch).toEqual({
      ok: false,
      error: { code: 'not-granted', sentence: BUS_ERROR_SENTENCES['not-granted'] },
    });
    expect(answers['state.read']).toEqual({ ok: true, value: null });
    expect(answers.custom).toMatchObject({ ok: false, error: { code: 'unknown-method' } });
    expect(ran).toEqual(['state.read']);
  });

  test('a method that needs a permission the owner lacks is refused even when it is named', async () => {
    ran.length = 0;
    const clock = clockAt();
    const answers: Record<string, unknown> = {};
    const supervisor = new HostedSupervisor({
      kind: TAILS,
      owner: OWNER,
      instance: INSTANCE,
      build: BUILD,
      clock,
      spawn: new FakeSpawn(callsHost(clock, ['fetch'], answers)),
      planFor,
      declaration: () => ({ hostMethods: ['fetch'] }),
      methods,
      handlers,
    });
    await supervisor.start();
    await settle(12);
    expect(answers.fetch).toMatchObject({ ok: false, error: { code: 'not-granted' } });
    expect(ran).toEqual([]);
  });
});

describe('a granted method nobody registered', () => {
  test('answers `unknown-method`, as it did before there was a grant', async () => {
    const clock = clockAt();
    const answers: Record<string, unknown> = {};
    const supervisor = new HostedSupervisor({
      kind: TAILS,
      owner: OWNER,
      instance: INSTANCE,
      build: BUILD,
      clock,
      spawn: new FakeSpawn(callsHost(clock, ['state.read'], answers)),
      planFor,
      declaration: () => ({ hostMethods: ['state.read'] }),
    });
    await supervisor.start();
    await settle(12);
    expect(answers['state.read']).toMatchObject({ ok: false, error: { code: 'unknown-method' } });
  });
});

describe('a stop that arrives while it is starting is not lost', () => {
  /** A promise the test settles by hand. */
  function gate(): { readonly open: () => void; readonly fail: () => void; readonly wait: Promise<void> } {
    let open!: () => void;
    let fail!: () => void;
    const wait = new Promise<void>((resolve, reject) => {
      open = resolve;
      fail = () => reject(new Error('gone'));
    });
    return { open, fail, wait };
  }

  test('a stop during the probe starts nothing, and leaves it stopped and uncounted', async () => {
    const clock = clockAt();
    const probe = gate();
    const spawn = new FakeSpawn(wellBehaved(clock));
    const supervisor = new HostedSupervisor({
      kind: TAILS,
      owner: OWNER,
      instance: INSTANCE,
      build: BUILD,
      clock,
      spawn,
      planFor: async launched => (await probe.wait, planFor(launched)),
      declaration: () => ({ hostMethods: [] }),
    });
    const starting = supervisor.start();
    await settle();
    expect(states(supervisor)).toBe('starting');

    const stopping = supervisor.stop();
    probe.open();
    await Promise.all([starting, stopping]);
    await run(clock, 60_000);

    expect(states(supervisor)).toBe('stopped');
    expect(spawn.starts).toHaveLength(0);
    expect(supervisor.status().budget.crashes).toBe(0);
  });

  test('a stop while the program is being started ends the new child and never restarts it', async () => {
    const clock = clockAt();
    const launch = gate();
    const inner = new FakeSpawn(wellBehaved(clock));
    const supervisor = new HostedSupervisor({
      kind: TAILS,
      owner: OWNER,
      instance: INSTANCE,
      build: BUILD,
      clock,
      spawn: { verify: () => inner.verify(), start: async plan => (await launch.wait, inner.start(plan)) },
      planFor,
      declaration: () => ({ hostMethods: [] }),
    });
    const starting = supervisor.start();
    await settle();

    const stopping = supervisor.stop();
    launch.open();
    await Promise.all([starting, stopping]);
    await run(clock, 60_000);

    expect(states(supervisor)).toBe('stopped');
    expect(inner.starts).toHaveLength(1);
    expect(inner.starts[0]?.killed()).toBe(true);
    expect(supervisor.status().budget.crashes).toBe(0);
    expect(supervisor.status().lastExit).toMatchObject({ counted: false });
  });

  test('a start that fails after a stop was asked is the stop, not a crash', async () => {
    const clock = clockAt();
    const launch = gate();
    const supervisor = new HostedSupervisor({
      kind: TAILS,
      owner: OWNER,
      instance: INSTANCE,
      build: BUILD,
      clock,
      spawn: {
        verify: async () => ({ kind: 'verified', sha256: BUILD }),
        start: async () => (await launch.wait, Promise.reject(new Error('no such program'))),
      },
      planFor,
      declaration: () => ({ hostMethods: [] }),
    });
    const starting = supervisor.start();
    await settle();

    const stopping = supervisor.stop();
    launch.fail();
    await Promise.all([starting, stopping]);
    await run(clock, 60_000);

    expect(states(supervisor)).toBe('stopped');
    expect(supervisor.status().budget.crashes).toBe(0);
  });

  test('after such a stop an owner start runs it normally', async () => {
    const clock = clockAt();
    const probe = gate();
    let slow = true;
    const spawn = new FakeSpawn(wellBehaved(clock));
    const supervisor = new HostedSupervisor({
      kind: TAILS,
      owner: OWNER,
      instance: INSTANCE,
      build: BUILD,
      clock,
      spawn,
      planFor: async launched => (slow ? await probe.wait : undefined, planFor(launched)),
      declaration: () => ({ hostMethods: [] }),
    });
    const starting = supervisor.start();
    await settle();
    const stopping = supervisor.stop();
    probe.open();
    await Promise.all([starting, stopping]);
    slow = false;

    await supervisor.start();
    await settle();

    expect(states(supervisor)).toBe('up');
    expect(spawn.starts).toHaveLength(1);
  });
});

describe('what the host says about how a process is confined', () => {
  test('the plan’s confinement sentence is on the status once it has started, and absent before', async () => {
    const clock = clockAt();
    const supervisor = supervise(clock, new FakeSpawn(wellBehaved(clock)));
    expect((supervisor.status() as { confinement?: unknown }).confinement).toBeUndefined();

    await supervisor.start();
    await settle();

    const status = supervisor.status() as { confinement?: { kind: string; sentence?: string } };
    expect(status.confinement?.kind).toBe('none');
    expect(status.confinement?.sentence).toContain('limits not enforced');
  });

  test('a confined process says which slice it is in', async () => {
    const clock = clockAt();
    const supervisor = new HostedSupervisor({
      kind: TAILS,
      owner: OWNER,
      instance: INSTANCE,
      build: BUILD,
      clock,
      spawn: new FakeSpawn(wellBehaved(clock)),
      planFor: async launched => ({
        ...(await planFor(launched)),
        confinement: { kind: 'scope', slice: 'ferretry_tails.slice' },
      }),
      declaration: () => ({}),
    });
    await supervisor.start();
    await settle();
    expect((supervisor.status() as { confinement?: unknown }).confinement).toEqual({
      kind: 'scope',
      slice: 'ferretry_tails.slice',
    });
  });
});

describe('a declaration that cannot be read', () => {
  test('is a start that failed: counted, restarted after the backoff, never stuck at `starting`', async () => {
    const clock = clockAt();
    let broken = true;
    const spawn = new FakeSpawn(wellBehaved(clock));
    const supervisor = new HostedSupervisor({
      kind: TAILS,
      owner: OWNER,
      instance: INSTANCE,
      build: BUILD,
      clock,
      spawn,
      planFor,
      declaration: () => {
        if (broken) throw new Error('manifest unreadable');
        return {};
      },
    });

    await supervisor.start();
    await settle();

    expect(states(supervisor)).toBe('restarting');
    expect(supervisor.status().lastExit).toMatchObject({ code: 'not-started', counted: true });
    broken = false;
    await run(clock, backoffMs(1));
    await settle();
    expect(states(supervisor)).toBe('up');
  });
});

describe('the state hook', () => {
  test('a hook that throws changes nothing: the process still starts, serves and stops', async () => {
    const clock = clockAt();
    const spawn = new FakeSpawn(wellBehaved(clock));
    const supervisor = new HostedSupervisor({
      kind: TAILS,
      owner: OWNER,
      instance: INSTANCE,
      build: BUILD,
      clock,
      spawn,
      planFor,
      declaration: () => ({ hostMethods: ['state.read'] }),
      onState: () => {
        throw new Error('the listener failed');
      },
    });
    await supervisor.start();
    await settle(8);
    expect(states(supervisor)).toBe('up');
    await supervisor.stop();
    expect(states(supervisor)).toBe('stopped');
  });

  test('hears each move once, in order, through a crash, a restart and a stop', async () => {
    const clock = clockAt();
    const spawn = new FakeSpawn(started => {
      if (spawn.starts.length === 1) {
        void settle(2).then(() => started.exit(1));
        return;
      }
      wellBehaved(clock)(started);
    });
    const heard: ProcessState[] = [];
    const supervisor = new HostedSupervisor({
      kind: TAILS,
      owner: OWNER,
      instance: INSTANCE,
      build: BUILD,
      clock,
      spawn,
      planFor,
      declaration: () => ({ hostMethods: ['state.read'] }),
      onState: state => heard.push(state),
    });

    await supervisor.start();
    await settle(8);
    await run(clock, backoffMs(1));
    await settle();
    await supervisor.stop();

    expect(heard[0]).toBe('starting');
    expect(heard).toContain('restarting');
    expect(heard).toContain('up');
    expect(heard.at(-1)).toBe('stopped');
    expect(heard.some((state, index) => index > 0 && heard[index - 1] === state)).toBe(false);
  });
});
