import { describe, expect, test } from 'bun:test';
import { HostedSupervisor } from '../../../host/hosted/lib/supervisor.ts';
import { BUILD, clockAt, FakeSpawn, INSTANCE, OWNER, planFor, settle, TAILS } from './rig.ts';

const refused = {
  kind: 'refused' as const,
  sentence: 'fyd tails is a different build than this daemon; reinstall',
};

describe('independent executable verification before spawning', () => {
  test('a different executable is refused before spawn, with the remedy visible in status', async () => {
    // Arrange: the candidate would echo FYD_HOSTED, but the host-side file check refuses it first.
    const clock = clockAt();
    const spawn = new FakeSpawn(() => undefined);
    let checked = 0;
    const subject = new HostedSupervisor({
      kind: TAILS,
      owner: OWNER,
      instance: INSTANCE,
      build: BUILD,
      clock,
      spawn: {
        verify: async () => {
          checked += 1;
          return refused;
        },
        start: plan => spawn.start(plan),
      },
      planFor,
      declaration: () => ({}),
    });

    // Act
    await subject.start();

    // Assert
    expect(checked).toBe(1);
    expect(spawn.starts).toHaveLength(0);
    expect(subject.status()).toMatchObject({
      state: 'restarting',
      buildCheck: refused,
      lastExit: { code: 'build-refused', counted: true, sentence: refused.sentence },
    });
    await subject.stop();
  });

  test('a source launch declares the executable-check gap on status while retaining hello admission', async () => {
    // Arrange
    const gap = { kind: 'gap' as const, sentence: 'GAP: source runs cannot prove the hosted executable build.' };
    const clock = clockAt();
    const spawn = new FakeSpawn(() => undefined);
    const subject = new HostedSupervisor({
      kind: TAILS,
      owner: OWNER,
      instance: INSTANCE,
      build: BUILD,
      clock,
      spawn: { verify: async () => gap, start: plan => spawn.start(plan) },
      planFor,
      declaration: () => ({}),
    });

    // Act
    await subject.start();

    // Assert
    expect(subject.status()).toMatchObject({ state: 'starting', buildCheck: gap });
    expect(spawn.starts).toHaveLength(1);
    await subject.stop();
  });

  test('a stop during executable verification prevents a spawn and never counts the refusal as a crash', async () => {
    // Arrange
    const clock = clockAt();
    const spawn = new FakeSpawn(() => undefined);
    let answer!: (value: typeof refused) => void;
    const pending = new Promise<typeof refused>(resolve => {
      answer = resolve;
    });
    const subject = new HostedSupervisor({
      kind: TAILS,
      owner: OWNER,
      instance: INSTANCE,
      build: BUILD,
      clock,
      spawn: { verify: () => pending, start: plan => spawn.start(plan) },
      planFor,
      declaration: () => ({}),
    });

    // Act
    const starting = subject.start();
    await settle();
    const stopping = subject.stop();
    answer(refused);
    await Promise.all([starting, stopping]);

    // Assert
    expect(spawn.starts).toHaveLength(0);
    expect(subject.status()).toMatchObject({ state: 'stopped', budget: { crashes: 0 } });
  });
});
