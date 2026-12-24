/**
 * Ferretry's own pinned copy of a harness is found before anything on PATH, for the two harness commands only, and a pinned
 * lookup that throws is a miss where the tool is found elsewhere, and no answer where it is not.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { CommandCache } from '../../../daemon/adapters/command-cache.ts';
import { harnessAwareWhich } from '../../../daemon/adapters/harness-lookup.ts';

function lookup(pinned: (name: string) => Promise<string | undefined>) {
  const asked: string[] = [];
  const which = harnessAwareWhich({
    which: async name => {
      asked.push(name);
      return name === 'claude' ? '/usr/bin/claude' : name === 'npm' ? '/usr/bin/npm' : undefined;
    },
    home: () => '/home/x',
    platform: { name: () => 'linux', prime: async () => undefined },
    pinned,
  });
  return { which, asked };
}

describe('harnessAwareWhich with a pinned copy', () => {
  it('answers the pinned path before PATH is asked', async () => {
    const { which, asked } = lookup(async name => (name === 'claude' ? '/fy/downloads/claude' : undefined));
    should(await which('claude')).equal('/fy/downloads/claude');
    should(asked).deepEqual([]);
  });

  it('falls through to PATH when there is no pinned copy', async () => {
    const { which } = lookup(async () => undefined);
    should(await which('claude')).equal('/usr/bin/claude');
  });

  it('treats a pinned lookup that throws as a miss', async () => {
    const { which } = lookup(async () => {
      throw new Error('disk gone');
    });
    should(await which('claude')).equal('/usr/bin/claude');
  });

  it('gives no answer when the look for the pinned copy fails and the tool is nowhere else', async () => {
    const failure = new Error('disk gone');
    const { which } = lookup(() => {
      throw failure;
    });
    let answered: unknown = 'an answer';
    await which('codex').catch((error: unknown) => {
      answered = error;
    });
    should(answered).equal(failure);
  });

  it('never asks for a pinned copy of a command that is not a harness', async () => {
    const seen: string[] = [];
    const { which } = lookup(async name => {
      seen.push(name);
      return '/fy/downloads/x';
    });
    should(await which('npm')).equal('/usr/bin/npm');
    should(seen).deepEqual([]);
  });

  it('is what the install check reads after the pinned run: a cached miss is replaced on refresh', async () => {
    let installed = false;
    const { which } = lookup(async () => (installed ? '/fy/downloads/codex' : undefined));
    const cache = new CommandCache({ which }, () => 1);
    await cache.prime(['codex']);
    should(cache.which('codex')).equal(undefined);
    installed = true;
    await cache.refresh(['codex']);
    should(cache.which('codex')).equal('/fy/downloads/codex');
  });
});
