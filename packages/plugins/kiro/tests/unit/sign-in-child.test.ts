import { describe, expect, test } from 'bun:test';
import { spawnKiroSignIn } from '../../daemon/lib/sign-in-child.ts';

const ENVIRONMENT = { HOME: '/private/home', XDG_DATA_HOME: '/home/owner/.local/share', KIRO_NO_AUTO_UPDATE: '1' };
const text = (words: string) =>
  new ReadableStream<Uint8Array>({
    start: c => {
      c.enqueue(new TextEncoder().encode(words));
      c.close();
    },
  });
const broken = () => new ReadableStream<Uint8Array>({ start: c => c.error(new Error('reset')) });

/** A spawn port that records what it was asked and hands back a child whose end the case decides. */
function port(
  options: { ignores?: readonly string[]; throws?: boolean; streams?: () => ReadableStream<Uint8Array> } = {},
) {
  const asked: { program?: string; args?: readonly string[]; options?: Record<string, unknown> } = {};
  const said: string[] = [];
  let exit: (code: number | null) => void = () => undefined;
  const exited = new Promise<number | null>(resolve => (exit = resolve));
  const kernel = {
    spawn: {
      start: (program: string, args: readonly string[], given: Record<string, unknown>) => {
        Object.assign(asked, { program, args, options: given });
        return {
          stdout: options.streams?.() ?? text('Select login'),
          stderr: options.streams?.() ?? text('noise'),
          write: (value: string) => {
            said.push(value);
            if (options.throws === true) throw new Error('closed');
          },
          kill: (signal: string) => {
            said.push(signal);
            if (options.throws === true) throw new Error('gone');
            if (options.ignores?.includes(signal) !== true) exit(null);
          },
          exited,
        };
      },
    },
  } as never;
  return { kernel, asked, said };
}
const now = async () => undefined;

describe('Kiro’s sign-in under a pseudo-terminal', () => {
  test('runs the full path under `script`, in its own group, tied to the daemon, with the fixed names and nothing else', async () => {
    const p = port();
    const chunks: string[] = [];
    spawnKiroSignIn(p.kernel, ENVIRONMENT, now)("/pinned/it's/kiro-cli", chunk => chunks.push(chunk));
    expect(p.asked.program).toBe('script');
    expect(p.asked.args).toEqual([
      '-qfec',
      `stty cols 1000 rows 50; exec '/pinned/it'\\''s/kiro-cli' login --use-device-flow`,
      '/dev/null',
    ]);
    expect(p.asked.options).toEqual({
      env: { ...ENVIRONMENT, SHELL: '/bin/sh', TERM: 'xterm-256color' },
      sealed: true,
      ownGroup: true,
      tied: true,
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(chunks.join('')).toBe('Select login');
  });
  test('a path that is not plain and absolute starts nothing', () => {
    for (const path of ['kiro-cli; rm x', '/a\n/b', '/a\0b']) {
      const p = port();
      expect(() => spawnKiroSignIn(p.kernel, ENVIRONMENT, now)(path, () => undefined)).toThrow();
      expect(p.asked.program).toBeUndefined();
    }
  });
  test('ended politely first, and killed when it does not listen; the end is waited for', async () => {
    const polite = port();
    await spawnKiroSignIn(polite.kernel, ENVIRONMENT, () => new Promise(() => undefined))('/k', () => undefined).end();
    expect(polite.said).toEqual(['SIGTERM']);
    const deaf = port({ ignores: ['SIGTERM'] });
    const child = spawnKiroSignIn(deaf.kernel, ENVIRONMENT, now)('/k', () => undefined);
    await child.end();
    expect(deaf.said).toEqual(['SIGTERM', 'SIGKILL']);
    expect(await child.exited).toBe(1);
  });
  test('a child that is gone already: a write is "not written", an end is quiet, a broken stream is no error', async () => {
    const p = port({ throws: true, streams: broken });
    const child = spawnKiroSignIn(p.kernel, ENVIRONMENT, now)('/k', () => undefined);
    expect(child.write('\r')).toBe(false);
    await child.end();
    expect(p.said).toEqual(['\r', 'SIGTERM', 'SIGKILL']);
    const fine = port();
    expect(spawnKiroSignIn(fine.kernel, ENVIRONMENT, now)('/k', () => undefined).write('\r')).toBe(true);
  });
});
