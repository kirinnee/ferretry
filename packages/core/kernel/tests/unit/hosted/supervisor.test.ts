import { describe, expect, test } from 'bun:test';
import {
  BUS_ERROR_SENTENCES,
  BUS_PROTOCOL,
  type BusCloseCode,
  type BusRequestId,
  type ProcessState,
} from '../../../contract/bus/index.ts';
import { BusEngine, FramedTransport } from '../../../bus/index.ts';
import { backoffMs } from '../../../host/hosted/lib/budget.ts';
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

  test('three crashes in ten minutes park it: nothing restarts it, every request answers `parked`, and an owner start clears the slate', async () => {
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
