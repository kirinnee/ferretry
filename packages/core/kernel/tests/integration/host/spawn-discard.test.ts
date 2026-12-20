import { describe, expect, test } from 'bun:test';
import { milliseconds } from '@ferretry/std';
import { bunSpawn } from '../../../host/adapters/process.ts';

const spawn = bunSpawn({ PATH: process.env.PATH ?? '/usr/bin:/bin' });

describe('kernel.spawn run with discardOutput reads the exit code and nothing else', () => {
  test('stdout and stderr are ignored at spawn: a child that prints a secret and exits 3 answers 3 and empty text', async () => {
    const result = await spawn.run('sh', ['-c', 'echo owner@example.com; echo oops >&2; exit 3'], {
      discardOutput: true,
    });
    expect(result).toEqual({ exitCode: 3, signal: null, stdout: '', stderr: '' });
  });

  test('a child that exits 0 answers 0', async () => {
    expect(await spawn.run('sh', ['-c', 'echo hi'], { discardOutput: true })).toEqual({
      exitCode: 0,
      signal: null,
      stdout: '',
      stderr: '',
    });
  });

  test('the deadline still ends a child that never exits: a signal, no exit code', async () => {
    const result = await spawn.run('sh', ['-c', 'sleep 30'], { discardOutput: true, timeout: milliseconds(300) });
    expect(result.exitCode).toBeNull();
    expect(result.signal).not.toBeNull();
    expect(result.stdout).toBe('');
  });

  test('without it the output is still kept', async () => {
    expect((await spawn.run('sh', ['-c', 'echo kept'])).stdout).toBe('kept\n');
  });
});

describe('discardOutput holds with extra pipes too', () => {
  test('a child that prints a secret with extraPipes: 1 still answers its exit code and empty text', async () => {
    const result = await spawn.run('sh', ['-c', 'echo owner@example.com; echo oops >&2; exit 4'], {
      discardOutput: true,
      extraPipes: 1,
    });
    expect(result).toEqual({ exitCode: 4, signal: null, stdout: '', stderr: '' });
  });
});
