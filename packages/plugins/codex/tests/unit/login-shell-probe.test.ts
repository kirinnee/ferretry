import { describe, it } from 'bun:test';
import should from 'should';
import type { SpawnPort } from '@ferretry/kernel/contract';
import { LoginShellProbe } from '../../daemon/adapters/login-shell.ts';

/** A spawn port that answers each `run` from a script and counts the questions it was asked. */
const spawnAnswering = (...answers: (Partial<{ exitCode: number | null; stdout: string }> | Error)[]) => {
  let asked = 0;
  const spawn = {
    run: async () => {
      const answer = answers[Math.min(asked++, answers.length - 1)] ?? { exitCode: 0, stdout: 'same\n' };
      if (answer instanceof Error) throw answer;
      return { exitCode: 0, signal: null, stdout: '', stderr: '', ...answer };
    },
  } as unknown as SpawnPort;
  return { spawn, asked: () => asked };
};

describe('the login-shell probe: does a login shell find ANOTHER fy than the ferret’s own', () => {
  it('says yes only when the shell said "another"', async () => {
    should(await new LoginShellProbe(spawnAnswering({ stdout: 'another\n' }).spawn).foundAnotherFy('r')).be.true();
    should(await new LoginShellProbe(spawnAnswering({ stdout: 'same\n' }).spawn).foundAnotherFy('r')).be.false();
  });

  it('says no, never throws, when the shell is not found, it ran out of time, the spawn was refused or it printed anything else', async () => {
    for (const answer of [
      { exitCode: 3 },
      { exitCode: null, stdout: 'another\n' },
      { stdout: 'another and more' },
      new Error('refused'),
    ])
      should(await new LoginShellProbe(spawnAnswering(answer).spawn).foundAnotherFy(undefined)).be.false();
  });

  it('asks once per account and daemon start, a failure included, never per launch', async () => {
    const { spawn, asked } = spawnAnswering(new Error('refused'), { stdout: 'another\n' });
    const probe = new LoginShellProbe(spawn);
    should(await probe.foundAnotherFy('a')).be.false();
    should(await probe.foundAnotherFy('a')).be.false();
    should(asked()).equal(1);
    should(await probe.foundAnotherFy('b')).be.true();
    should(asked()).equal(2);
  });
});
