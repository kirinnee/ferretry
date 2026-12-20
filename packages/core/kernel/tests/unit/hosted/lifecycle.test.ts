import { describe, expect, test } from 'bun:test';
import { runHostedChild } from '../../../host/hosted/lib/child.ts';
import { HOSTED_ENVIRONMENT } from '../../../host/hosted/lib/launch.ts';
import { HostedSupervisor } from '../../../host/hosted/lib/supervisor.ts';
import { BUILD, clockAt, FakeSpawn, INSTANCE, OWNER, planFor, settle, TAILS } from './rig.ts';

function rig(hello = false) {
  const clock = clockAt();
  const spawn = new FakeSpawn(started => {
    if (hello)
      void runHostedChild({
        identity: started.plan.env[HOSTED_ENVIRONMENT],
        link: started.link,
        clock: clockAt(),
        say: () => undefined,
      });
  }, false);
  const subject = new HostedSupervisor({
    kind: TAILS,
    owner: OWNER,
    instance: INSTANCE,
    build: BUILD,
    clock,
    spawn,
    planFor,
    declaration: () => ({}),
  });
  return { clock, spawn, subject };
}

describe('joining a hosted child before replacing it', () => {
  test('concurrent stops share one drain and both finish when the child exits, without an orphaned deadline', async () => {
    // Arrange
    const { clock, spawn, subject } = rig(true);
    await subject.start();
    await settle();
    let firstDone = false;
    let secondDone = false;

    // Act
    const first = subject.stop().then(() => {
      firstDone = true;
    });
    const second = subject.stop().then(() => {
      secondDone = true;
    });
    await settle();
    spawn.starts[0]?.exit(0);
    await settle();

    // Assert: both promises finish before advancing the drain clock.
    expect(firstDone).toBe(true);
    expect(secondDone).toBe(true);
    expect(clock.pending()).toBe(0);
    await Promise.all([first, second]);
    await clock.advance(60_000);
    await settle();
    expect(subject.status().budget.crashes).toBe(0);
    expect(spawn.starts).toHaveLength(1);
  });

  test('stop before hello ends the live child and joins its exit without counting a crash', async () => {
    // Arrange: start has returned, but no hello has arrived.
    const { clock, spawn, subject } = rig();
    await subject.start();
    await settle();
    let stopped = false;

    // Act
    const stopping = subject.stop().then(() => {
      stopped = true;
    });
    await settle();

    // Assert: kill is requested now, and stop remains pending until exit.
    expect(spawn.starts[0]?.killed()).toBe(true);
    expect(stopped).toBe(false);
    spawn.starts[0]?.exit('SIGKILL');
    await stopping;
    await clock.advance(60_000);
    await settle();
    expect(subject.status().state).toBe('stopped');
    expect(subject.status().lastExit).toMatchObject({ code: 'asked', counted: false });
    expect(spawn.starts).toHaveLength(1);
  });

  test('stop during crash teardown joins the exit and prevents the old run from restarting', async () => {
    // Arrange: missed beats end an admitted bus, but kill has not yet reaped the child.
    const { clock, spawn, subject } = rig(true);
    await subject.start();
    await settle();
    await clock.advance(10_000);
    await settle();
    expect(spawn.starts[0]?.killed()).toBe(true);
    let stopped = false;

    // Act
    const stopping = subject.stop().then(() => {
      stopped = true;
    });
    await settle();

    // Assert
    expect(stopped).toBe(false);
    spawn.starts[0]?.exit('SIGKILL');
    await stopping;
    await clock.advance(60_000);
    await settle();
    expect(subject.status().state).toBe('stopped');
    expect(subject.status().budget.crashes).toBe(0);
    expect(spawn.starts).toHaveLength(1);
  });

  test('an owner start during teardown waits for exit, then starts exactly one replacement', async () => {
    // Arrange
    const { clock, spawn, subject } = rig(true);
    await subject.start();
    await settle();
    await clock.advance(10_000);
    await settle();
    const stopping = subject.stop();

    // Act
    const starting = subject.start();
    await settle();
    expect(spawn.starts).toHaveLength(1);
    spawn.starts[0]?.exit('SIGKILL');
    await Promise.all([stopping, starting]);

    // Assert: the old exit cannot replace or clear the new run.
    expect(spawn.starts).toHaveLength(2);
    expect(subject.status().state).toBe('up');
    const stoppingAgain = subject.stop();
    spawn.starts[1]?.exit(0);
    await stoppingAgain;
    await clock.advance(60_000);
    await settle();
    expect(spawn.starts).toHaveLength(2);
    expect(subject.status().state).toBe('stopped');
  });

  for (const hello of [false, true]) {
    test(`a disconnected child ${hello ? 'after' : 'before'} hello gets an exit grace, then is ended and reaped`, async () => {
      // Arrange
      const { clock, spawn, subject } = rig(hello);
      await subject.start();
      await settle();
      expect(subject.status().state).toBe(hello ? 'up' : 'starting');

      // Act: disconnect without exiting, and pass the bounded grace.
      spawn.starts[0]?.link.close();
      await settle();
      expect(spawn.starts[0]?.killed()).toBe(false);
      await clock.advance(999);
      await settle();
      expect(spawn.starts[0]?.killed()).toBe(false);
      await clock.advance(1);
      await settle();

      // Assert: restarting waits for reaping, even after the deadline.
      expect(spawn.starts[0]?.killed()).toBe(true);
      expect(spawn.starts).toHaveLength(1);
      spawn.starts[0]?.exit('SIGKILL');
      await settle();
      expect(subject.status().state).toBe('restarting');
      expect(subject.status().budget.crashes).toBe(1);
      await clock.advance(1_000);
      await settle();
      expect(spawn.starts).toHaveLength(2);
    });
  }

  test('a later stop cancels an owner start that is still joining teardown', async () => {
    // Arrange
    const { clock, spawn, subject } = rig();
    await subject.start();
    await clock.advance(5_000);
    await settle();

    // Act
    const starting = subject.start();
    const stopping = subject.stop();
    spawn.starts[0]?.exit('SIGKILL');
    await Promise.all([starting, stopping]);
    await clock.advance(60_000);
    await settle();

    // Assert
    expect(subject.status().state).toBe('stopped');
    expect(spawn.starts).toHaveLength(1);
  });

  test('two owner starts join a crash exit and make one replacement, retaining the crash', async () => {
    // Arrange
    const { clock, spawn, subject } = rig(true);
    await subject.start();
    await settle();
    await clock.advance(10_000);
    await settle();

    // Act
    let firstStarted = false;
    let secondStarted = false;
    const first = subject.start().then(() => {
      firstStarted = true;
    });
    const second = subject.start().then(() => {
      secondStarted = true;
    });
    await settle();
    expect(spawn.starts).toHaveLength(1);
    expect(firstStarted).toBe(false);
    expect(secondStarted).toBe(false);
    spawn.starts[0]?.exit('SIGKILL');
    await Promise.all([first, second]);
    await settle();
    expect(spawn.starts).toHaveLength(2);
    await clock.advance(1_000);
    await settle();

    // Assert: the old backoff cannot launch an extra child.
    expect(subject.status().state).toBe('up');
    expect(subject.status().budget.crashes).toBe(1);
    expect(spawn.starts).toHaveLength(2);
  });

  test('stop during a disconnected admitted child’s grace ends it immediately', async () => {
    // Arrange
    const { clock, spawn, subject } = rig(true);
    await subject.start();
    await settle();
    spawn.starts[0]?.link.close();
    await settle();

    // Act
    const stopping = subject.stop();
    await settle();
    expect(spawn.starts[0]?.killed()).toBe(true);
    spawn.starts[0]?.exit('SIGKILL');
    await stopping;
    await clock.advance(60_000);
    await settle();

    // Assert
    expect(subject.status().lastExit).toMatchObject({ code: 'asked', counted: false });
    expect(spawn.starts).toHaveLength(1);
  });

  test('three disconnected children exhaust the crash budget and park the supervisor', async () => {
    // Arrange
    const { clock, spawn, subject } = rig();
    await subject.start();

    // Act
    for (let crash = 0; crash < 3; crash += 1) {
      spawn.starts[crash]?.link.close();
      await settle();
      await clock.advance(1_000);
      await settle();
      expect(spawn.starts[crash]?.killed()).toBe(true);
      spawn.starts[crash]?.exit('SIGKILL');
      await settle();
      await clock.advance(2 ** crash * 1_000);
      await settle();
    }
    await clock.advance(60_000);
    await settle();

    // Assert
    expect(subject.status().state).toBe('parked');
    expect(subject.status().budget.crashes).toBe(3);
    expect(subject.status().lastExit).toMatchObject({ code: 'pipe-closed', counted: true });
    expect(spawn.starts).toHaveLength(3);
  });
});

test('the latest start wins while a stop is joining the initial plan', async () => {
  const gate = Promise.withResolvers<void>();
  const spawn = new FakeSpawn(() => {});
  const subject = new HostedSupervisor({
    kind: TAILS,
    owner: OWNER,
    instance: INSTANCE,
    build: BUILD,
    clock: clockAt(),
    spawn,
    planFor: async launched => {
      await gate.promise;
      return await planFor(launched);
    },
    declaration: () => ({}),
  });
  const first = subject.start();
  const stop = subject.stop();
  const start = subject.start();
  gate.resolve();
  await Promise.all([first, stop, start]);
  expect(spawn.starts).toHaveLength(1);
  expect(spawn.starts[0]?.killed()).toBe(false);
  await subject.stop();
});
