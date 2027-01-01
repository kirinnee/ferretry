/** Which starts say that the person's own ssh keys are not for this ferret, and that nothing else about them changes. */
import { describe, expect, test } from 'bun:test';
import type { GitAccount } from '../../contract/index.ts';
import { FerretSettings } from '../../daemon/features/launch/ferret-settings.ts';
import { accountLaunchParts } from '../../daemon/features/launch/parts.ts';
import { CHECKOUT_UNREAD } from '../../daemon/lib/account-for-folder.ts';
import { shippedHarnessFacts } from '../support/harness-facts.ts';
import { account, project } from '../support/launch-key-unavailable.ts';
import { fakeCheckouts } from './fake-checkouts.ts';

function world(writable = true) {
  const files = new Map<string, string>();
  const now = { linked: true, servable: true, signing: true, unread: false };
  const settings = new FerretSettings({
    folder: {
      path: '/gh',
      isPrivate: async () => writable,
      read: async name => files.get(name),
      publish: async (name, text) => void files.set(name, text),
    },
    tools: async () => ({ sshHelper: '/gh/shims/git-ssh', refuseToSign: '/gh/shims/git-refuse-to-sign' }),
    person: async () => ({ rules: [], transports: new Map() }),
    log: { warn: () => undefined },
  });
  const projects = () => [
    project('/work/app', { repos: [{ path: '.' }] as never, ...(now.linked ? { accounts: ['github-1'] } : {}) }),
  ];
  const start = async (folder: string, harness = 'claude-code') => {
    const parts = await accountLaunchParts({
      settings,
      harnessFacts: shippedHarnessFacts,
      commonDirectory: async asked => (now.unread ? CHECKOUT_UNREAD : await fakeCheckouts(projects())(asked)),
      projects: async () => projects(),
      accounts: async (): Promise<readonly GitAccount[]> => [account(1, 'ann')],
      kit: async () => {
        if (!now.servable) throw new Error('no agent');
        return { socket: '/s', publicKeyFile: '/p', knownHosts: '/k', auth: true, signing: now.signing };
      },
      closedPushes: async () => '/gh/closed-pushes.gitconfig',
      sshHelper: async () => '/gh/shims/git-ssh',
      signingAgent: async () => '/gh/ann.sig',
    }).parts({ ferret: 'f1', folder, harness } as never);
    return parts.flatMap(part => (part.kind === 'pane-env' ? [part] : []));
  };
  return { now, start, files };
}
const says = (parts: readonly { readonly personSshKeys?: string }[]) => parts.map(part => part.personSshKeys);

describe('the person’s ssh keys', () => {
  test('are not for a ferret of an account, whatever its harness, also where its key is late', async () => {
    const w = world();
    for (const harness of ['claude-code', 'codex', 'dsh'])
      expect(says(await w.start('/work/app', harness))).toEqual(['hidden-in-sandbox']);
    w.now.servable = false;
    expect(says(await w.start('/work/app'))).toEqual(['hidden-in-sandbox']);
  });
  test('nor for one whose account is gone, and the agent of the person stays as it is in its environment', async () => {
    const w = world();
    await w.start('/work/app');
    w.now.linked = false;
    const gone = await w.start('/work/app');
    expect(says(gone)).toEqual(['hidden-in-sandbox']);
    expect(gone[0]?.env).not.toHaveProperty('SSH_AUTH_SOCK');
  });
  test('nor while Git gives no answer about the folder of a ferret that has an account', async () => {
    const w = world();
    await w.start('/work/app');
    w.now.unread = true;
    expect(says(await w.start('/trees/x'))).toEqual(['hidden-in-sandbox']);
  });
  test('also where the settings file cannot be written', async () => {
    const w = world(false);
    expect(says(await w.start('/work/app'))).toEqual(['hidden-in-sandbox']);
    w.now.servable = false;
    expect(says(await w.start('/work/app'))).toEqual(['hidden-in-sandbox']);
  });
  test('stay as they are where there never was an account', async () => {
    const w = world();
    expect(says(await w.start('/elsewhere'))).toEqual([undefined]);
    w.now.linked = false;
    expect(says(await w.start('/work/app'))).toEqual([undefined]);
  });
  test('stay above linked repositories, where Git is the person’s, also for a ferret that had an account', async () => {
    for (const before of [false, true]) {
      const w = world();
      if (before) await w.start('/work/app');
      expect(says(await w.start('/work'))).toEqual([undefined]);
      expect([...w.files.values()].join('')).toContain('closed-pushes.gitconfig');
    }
  });
});
