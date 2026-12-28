import { describe, expect, test } from 'bun:test';
import { runningFrom } from '../../daemon/adapters/running-from.ts';

const FOLDER = '/state/downloads/claude-code/2.1.337';

interface Call {
  readonly program: string;
  readonly args: readonly string[];
  readonly sealed: boolean | undefined;
}

/** A spawn whose programs answer from a table: a string is stdout (exit 0), a number an exit code, `'missing'` cannot start. */
function spawnOf(answers: Record<string, string | number | 'missing'>) {
  const calls: Call[] = [];
  return {
    calls,
    spawn: {
      run: async (program: string, args: readonly string[], options?: { sealed?: boolean }) => {
        calls.push({ program, args, sealed: options?.sealed });
        const answer = answers[program] ?? 'missing';
        if (answer === 'missing') throw new Error('ENOENT');
        return typeof answer === 'number'
          ? { exitCode: answer, signal: null, stdout: '', stderr: '' }
          : { exitCode: 0, signal: null, stdout: answer, stderr: '' };
      },
    },
  };
}

describe('whether a live process runs from beneath a folder (the absolute system ps, sealed, never a bare ps)', () => {
  test('a command line that names the folder is a yes, whether it is the program or an argument of a shell', async () => {
    const world = spawnOf({ '/bin/ps': `/sbin/init\n${FOLDER}/package/claude --resume\n` });
    expect(await runningFrom(world.spawn)(FOLDER)).toBe(true);
    const shell = spawnOf({ '/bin/ps': `bash -c exec ${FOLDER}/package/claude --resume\n` });
    expect(await runningFrom(shell.spawn)(`${FOLDER}/`)).toBe(true);
    expect(world.calls).toEqual([{ program: '/bin/ps', args: ['-ww', '-axo', 'args='], sealed: true }]);
  });

  test('another version folder, a folder that only starts the same, and no process at all are a no', async () => {
    for (const listing of [
      '/state/downloads/claude-code/2.1.353/package/claude\n',
      `${FOLDER}0/package/claude\n`,
      '/sbin/init\n/bin/zsh -l\n',
      '',
    ])
      expect(await runningFrom(spawnOf({ '/bin/ps': listing }).spawn)(FOLDER)).toBe(false);
  });

  test('the second system ps is tried only when the first cannot start; a ps that ran and failed is "cannot say"', async () => {
    const second = spawnOf({ '/usr/bin/ps': `${FOLDER}/package/claude\n` });
    expect(await runningFrom(second.spawn)(FOLDER)).toBe(true);
    expect(second.calls.map(call => call.program)).toEqual(['/bin/ps', '/usr/bin/ps']);
    const failed = spawnOf({ '/bin/ps': 1, '/usr/bin/ps': `${FOLDER}/package/claude\n` });
    expect(await runningFrom(failed.spawn)(FOLDER)).toBeUndefined();
    expect(failed.calls.map(call => call.program)).toEqual(['/bin/ps']);
  });

  test('no ps that can start is "cannot say", never a no', async () => {
    expect(await runningFrom(spawnOf({}).spawn)(FOLDER)).toBeUndefined();
  });
});
