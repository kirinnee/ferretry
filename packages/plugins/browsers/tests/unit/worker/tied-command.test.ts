import { describe, expect, test } from 'bun:test';
import { type ChildHandle, type SpawnOptions, TIED_GRACE_SECONDS } from '@ferretry/kernel/contract';
import { vncSupervisorArguments, vncSupervisorKillAfterSeconds } from '../../../daemon/worker/control/policy.ts';
import { tiedSpawn } from '../../../daemon/worker/tied-command.ts';
import manifest from '../../../manifest.ts';

describe('tiedSpawn', () => {
  const calls: { program: string; args: readonly string[]; options?: SpawnOptions | undefined }[] = [];
  const handle = { pid: 7 } as ChildHandle;
  const spawn = tiedSpawn({
    run: async (program, args, options) => {
      calls.push({ program, args, options });
      return { exitCode: 0, signal: null, stdout: 'v1', stderr: '' };
    },
    start: (program, args, options) => {
      calls.push({ program, args, options });
      return handle;
    },
  });

  test('asks the kernel for a tied start of the program itself: no shell, no arguments of its own', () => {
    const env = { A: '1' };
    expect(spawn.start('/opt/google-chrome', ['--a b', '$(x)'], { env })).toBe(handle);
    expect(calls.pop()).toEqual({
      program: '/opt/google-chrome',
      args: ['--a b', '$(x)'],
      options: { env, tied: true },
    });
  });

  test('passes a program that is run to its end straight through', async () => {
    expect((await spawn.run('chrome', ['--version'])).stdout).toBe('v1');
    expect(calls.pop()).toEqual({ program: 'chrome', args: ['--version'], options: undefined });
  });
});

describe('the manifest and the tie', () => {
  test('holds no shell grant: the watcher is the kernel’s, never a program this plugin may run', () => {
    const spawned = (manifest.permissions?.spawn ?? []).flatMap((entry): string[] =>
      typeof entry === 'string' ? [entry] : [],
    );
    expect(spawned).not.toContain('sh');
    expect(spawned.filter(entry => /(^|\/)(ba|z|da|k)?sh$/u.test(entry))).toEqual([]);
  });

  test('the VNC supervisor finishes its own escalation inside the grace the tie gives it', () => {
    // The tie kills the supervisor itself after the grace; a supervisor killed first never kills x11vnc.
    expect(vncSupervisorKillAfterSeconds).toBeLessThan(TIED_GRACE_SECONDS);
    expect(vncSupervisorArguments('timeout', 60, ['x11vnc'])).toContain(
      `--kill-after=${vncSupervisorKillAfterSeconds}`,
    );
  });
});
