import { describe, expect, test } from 'bun:test';
import type { SpawnResult } from '@ferretry/kernel/contract';
import { sshKeyTools } from '../../../daemon/adapters/ssh-tools.ts';
import { generateEd25519 } from '../../../daemon/lib/ssh-agents/openssh.ts';

type Run = (
  program: string,
  args: readonly string[],
  options?: { stdin?: string; sealed?: boolean },
) => Promise<SpawnResult>;
const done = (stdout: string, exitCode: number | null = 0): SpawnResult => ({
  exitCode,
  signal: null,
  stdout,
  stderr: '',
});

function tools(run: Run) {
  const calls: unknown[] = [];
  return {
    calls,
    tools: sshKeyTools(
      {
        run: async (program: string, args: readonly string[], options?: { stdin?: string }) => {
          calls.push([program, args, options?.stdin !== undefined]);
          return await run(program, args, options);
        },
      } as never,
      {
        keygen: async () => ({ program: '/usr/bin/ssh-keygen' }),
        keyscan: async () => ({ program: '/usr/bin/ssh-keyscan' }),
      },
    ),
  };
}

describe('ssh-keygen for a pasted key', () => {
  test('reads the key on stdin with the empty passphrase, sealed, and answers the one public line', async () => {
    const t = tools(async () => done('ssh-ed25519 AAAAC3Nza comment\n'));
    expect(await t.tools.publicKeyOf('KEY')).toBe('ssh-ed25519 AAAAC3Nza comment');
    expect(t.calls).toEqual([['/usr/bin/ssh-keygen', ['-y', '-P', '', '-f', '/dev/stdin'], true]]);
  });

  test('a key it cannot read, an answer that is no public line, and a program that fails all read as no key', async () => {
    expect(await tools(async () => done('', 255)).tools.publicKeyOf('KEY')).toBeUndefined();
    expect(
      await tools(async () => done('Load key "/dev/stdin": error in libcrypto')).tools.publicKeyOf('KEY'),
    ).toBeUndefined();
    expect(
      await tools(async () => {
        throw new Error('spawn failed');
      }).tools.publicKeyOf('KEY'),
    ).toBeUndefined();
  });

  test('makes a fresh ed25519 key in process', () => {
    expect(
      tools(async () => done(''))
        .tools.generate('c')
        .publicKey.startsWith('ssh-ed25519 '),
    ).toBe(true);
  });
});

describe('ssh-keyscan for the host keys a server shows', () => {
  const key = (type: string) => {
    const made = generateEd25519('x');
    return { line: `box ${type} ${made.publicKey.split(' ')[1] as string}`, fingerprint: made.fingerprint };
  };

  test('asks for the three types on the port given, ends options with --, and answers one key per type with its fingerprint', async () => {
    const first = key('ssh-ed25519');
    const again = key('ssh-ed25519');
    const rsa = key('ssh-rsa');
    const t = tools(async () => done(`# box:2200 SSH-2.0\n${first.line}\n${again.line}\n${rsa.line}\nnonsense\n`));
    const seen = await t.tools.scan('box', 2200);
    expect(seen.map(each => [each.type, each.fingerprint])).toEqual([
      ['ssh-ed25519', first.fingerprint],
      ['ssh-rsa', rsa.fingerprint],
    ]);
    expect(t.calls).toEqual([
      ['/usr/bin/ssh-keyscan', ['-T', '5', '-t', 'ed25519,ecdsa,rsa', '-p', '2200', '--', 'box'], false],
    ]);
  });

  test('a server that shows nothing, or a scan that fails, says so in words', async () => {
    const quiet = tools(async () => done(''));
    await expect(quiet.tools.scan('box', undefined)).rejects.toThrow('box showed no host key');
    expect(quiet.calls).toEqual([['/usr/bin/ssh-keyscan', ['-T', '5', '-t', 'ed25519,ecdsa,rsa', '--', 'box'], false]]);
    await expect(
      tools(async () => {
        throw new Error('timeout');
      }).tools.scan('box', 22),
    ).rejects.toThrow('showed no host key');
  });
});
