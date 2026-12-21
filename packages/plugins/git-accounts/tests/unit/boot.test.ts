import { describe, expect, test } from 'bun:test';
import type { GitAccountId } from '../../contract/index.ts';
import { type BootPorts, bootGitAccounts } from '../../daemon/lib/boot.ts';

const ALICE = 'alice' as GitAccountId;
const BOB = 'bob' as GitAccountId;

/** A boot whose every step records its name; `overrides` replaces a step. */
function ports(overrides: Partial<BootPorts> = {}): {
  readonly ports: BootPorts;
  readonly steps: string[];
  readonly warnings: { message: string; context?: unknown }[];
} {
  const steps: string[] = [];
  const warnings: { message: string; context?: unknown }[] = [];
  return {
    steps,
    warnings,
    ports: {
      gpgAccounts: async () => {
        steps.push('gpgAccounts');
        return [ALICE, BOB];
      },
      sweepLeftovers: async () => {
        steps.push('sweep');
      },
      warmKeys: async () => {
        steps.push('warmKeys');
      },
      warmGpg: async ids => {
        steps.push(`warmGpg:${ids.join(',')}`);
      },
      warn: (message, context) => {
        warnings.push(context === undefined ? { message } : { message, context });
      },
      ...overrides,
    },
  };
}

describe('bootGitAccounts — bringing the agents back after a restart', () => {
  test('sweeps the leftovers before it warms anything, then warms the project keys and the GPG keys it read', async () => {
    const boot = ports();
    await bootGitAccounts(boot.ports);
    expect(boot.steps).toEqual(['gpgAccounts', 'sweep', 'warmKeys', 'warmGpg:alice,bob']);
    expect(boot.warnings).toEqual([]);
  });

  test('names each account whose GPG key it could not bring back, and goes on', async () => {
    const boot = ports({
      warmGpg: async (ids, failed) => {
        for (const id of ids) if (id === BOB) failed(id);
      },
    });
    await bootGitAccounts(boot.ports);
    expect(boot.warnings).toEqual([
      { message: 'git-accounts: an account GPG key was not brought back at boot', context: { account: 'bob' } },
    ]);
  });

  test('never rejects: a failed step is one warning and the later steps do not run', async () => {
    const boot = ports({
      sweepLeftovers: async () => {
        throw new Error('ps failed');
      },
    });
    await expect(bootGitAccounts(boot.ports)).resolves.toBeUndefined();
    expect(boot.steps).toEqual(['gpgAccounts']);
    expect(boot.warnings).toEqual([{ message: 'git-accounts: the project keys were not brought back at boot' }]);
  });
});
