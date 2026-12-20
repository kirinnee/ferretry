import { describe, expect, test } from 'bun:test';
import type { ChildHandle, SpawnOptions } from '@ferretry/kernel/contract';
import { tiedSpawn } from '../../../daemon/worker/tied-command.ts';

describe('tiedSpawn', () => {
  const calls: { program: string; args: readonly string[]; options?: SpawnOptions | undefined }[] = [];
  const handle = { pid: 7 } as ChildHandle;
  const spawn = tiedSpawn(
    {
      run: async (program, args, options) => {
        calls.push({ program, args, options });
        return { exitCode: 0, signal: null, stdout: 'v1', stderr: '' };
      },
      start: (program, args, options) => {
        calls.push({ program, args, options });
        return handle;
      },
    },
    42,
  );

  test('starts a shell that is told the owner and then runs the program with its arguments untouched', () => {
    const env = { A: '1' };
    expect(spawn.start('/opt/google-chrome', ['--a b', '$(x)'], { env })).toBe(handle);
    const call = calls.pop();
    expect(call?.program).toBe('/bin/sh');
    expect(call?.args[0]).toBe('-c');
    expect(call?.args[3]).toBe('42');
    expect(call?.args.slice(5)).toEqual(['/opt/google-chrome', '--a b', '$(x)']);
    expect(call?.options).toEqual({ env });
  });

  test('passes a program that is run to its end straight through', async () => {
    expect((await spawn.run('chrome', ['--version'])).stdout).toBe('v1');
    expect(calls.pop()).toEqual({ program: 'chrome', args: ['--version'], options: undefined });
  });
});
