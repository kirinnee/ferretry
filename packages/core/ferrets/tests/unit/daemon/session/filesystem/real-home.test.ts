import { describe, expect, test } from 'bun:test';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { isSecretPath } from '@ferretry/std';
import { realHomeOf } from '../../../../../daemon/adapters/session/filesystem/index.ts';

const kernelOf = (real: () => Promise<string>): Pick<KernelPorts, 'roots' | 'paths'> =>
  ({
    paths: { home: () => '/home/kirin' },
    roots: { root: () => ({ resolve: () => ({ ok: true, value: 'held' }), realPath: real }) },
  }) as unknown as Pick<KernelPorts, 'roots' | 'paths'>;

describe('realHomeOf', () => {
  test('a home reached through a link becomes the real folder, so a pinned root of it matches', async () => {
    const home = realHomeOf(kernelOf(async () => '/var/home/kirin'));
    await Promise.resolve();
    await Promise.resolve();

    expect(home.current()).toBe('/var/home/kirin');
    // The unresolved spelling never matched the real root; the resolved one does.
    expect(isSecretPath('.claude/history.jsonl', { root: '/var/home/kirin', home: '/home/kirin' })).toBe(false);
    expect(isSecretPath('.claude/history.jsonl', { root: '/var/home/kirin', home: home.current() })).toBe(true);
  });

  test('a home that cannot be resolved stays as reported', async () => {
    const home = realHomeOf(
      kernelOf(async () => {
        throw new Error('gone');
      }),
    );
    await Promise.resolve();
    await Promise.resolve();

    expect(home.current()).toBe('/home/kirin');
  });
});
