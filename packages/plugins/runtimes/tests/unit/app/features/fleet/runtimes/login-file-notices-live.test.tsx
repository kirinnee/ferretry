import { describe, expect, it } from 'bun:test';
import { LoginFileNotices } from '../../../../../../app/features/fleet/runtimes/login-file-notices.tsx';
import type { RuntimesClient } from '../../../../../../app/lib/client.ts';
import { interact, mount } from '../../../../support/dom.ts';
import { live } from './support-a.ts';

/** A status answer naming one made-up login file in one state. */
const answer = (state: 'pending' | 'invalid' | 'ok') => ({
  files: [{ path: 'logins/work.yaml', state }],
  issues: [],
  pending: [],
});

interface Gate {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

/** A client whose status reads wait, one by one, until the test answers them (in any order). */
const gatedStatus = () => {
  const reads: Gate[] = [];
  const client: RuntimesClient = {
    call: (() =>
      new Promise<unknown>((resolve, reject) => {
        reads.push({ resolve, reject });
      })) as RuntimesClient['call'],
  };
  return { client, reads };
};

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
  });
};

/** A status answer with three made-up login files: one with no version in effect, one broken with a last good one, one that waits. */
const three = {
  files: [
    { path: 'logins/amber.yaml', state: 'pending' },
    { path: 'logins/birch.yaml', state: 'invalid' },
    { path: 'logins/cedar.yaml', state: 'invalid' },
  ],
  issues: [
    { path: 'logins/birch.yaml', line: 2, severity: 'error', message: 'a made-up problem' },
    { path: 'logins/cedar.yaml', line: 2, severity: 'error', message: 'a made-up problem' },
  ],
  pending: [],
};

describe('the one card of login files that need the owner', () => {
  it('draws ONE card with a line per login by name, worst first, each with an Open link to Settings › Files', async () => {
    window.history.pushState({}, '', '/d/box/settings/runtimes/runtimes');
    const { client, reads } = gatedStatus();
    const mounted = await mount(<LoginFileNotices client={live(client).client} knownLogins={['amber', 'birch']} />);
    await interact(() => reads[0]?.resolve(three));
    await settle();

    expect(mounted.container.querySelectorAll('[data-login-file-notices]')).toHaveLength(1);
    const lines = [...mounted.container.querySelectorAll<HTMLElement>('[data-login-file-notice]')];
    expect(lines.map(line => line.dataset.loginFileNotice)).toEqual(['cedar', 'birch', 'amber']);
    expect(lines.map(line => line.querySelector('p')?.textContent)).toEqual([
      'cedar: No ferret can use this login. Mistake in line 2.',
      'birch: Mistake in line 2. The last good version is used.',
      'amber: A change waits for your yes. Until then the old version is used.',
    ]);
    const open = [...mounted.container.querySelectorAll<HTMLAnchorElement>('a[data-login-file-open]')];
    // Each link says WHICH login it opens, and leads to that file.
    expect(open.map(link => link.getAttribute('aria-label'))).toEqual(['Open cedar', 'Open birch', 'Open amber']);
    expect(open.map(link => link.getAttribute('href'))).toEqual([
      '/d/box/settings/kernel/files?file=logins%2Fcedar.yaml',
      '/d/box/settings/kernel/files?file=logins%2Fbirch.yaml',
      '/d/box/settings/kernel/files?file=logins%2Famber.yaml',
    ]);
    // Only what cannot be done is in the danger colour: cedar's sentence, not birch's or amber's.
    expect(lines.map(line => line.querySelector('.text-err')?.textContent ?? null)).toEqual([
      'No ferret can use this login.',
      null,
      null,
    ]);
    await mounted.unmount();
  });
});

describe('the notices on Settings › Runtimes while the file moves', () => {
  it('draws only the NEWEST read when an older answer comes last', async () => {
    const { client, reads } = gatedStatus();
    const wired = live(client);
    const mounted = await mount(<LoginFileNotices client={wired.client} knownLogins={['work']} />);
    await settle();
    expect(reads).toHaveLength(1);

    await interact(() => wired.emit('kernel.config-changed', { plugin: 'logins', path: 'logins/work.yaml' }));
    await settle();
    expect(reads).toHaveLength(2);

    // The newer read answers first (the file is fine again), the older one comes last (it still says waiting).
    await interact(() => reads[1]?.resolve(answer('ok')));
    await interact(() => reads[0]?.resolve(answer('pending')));
    await settle();

    expect(mounted.container.querySelector('[data-login-file-notice]')).toBeNull();
    await mounted.unmount();
  });

  it('keeps the notice already drawn when a re-read fails', async () => {
    const { client, reads } = gatedStatus();
    const wired = live(client);
    const mounted = await mount(<LoginFileNotices client={wired.client} knownLogins={['work']} />);
    await interact(() => reads[0]?.resolve(answer('pending')));
    await settle();
    expect(mounted.container.querySelector('[data-login-file-notice]')?.textContent).toContain(
      'A change waits for your yes',
    );

    await interact(() => wired.emit('kernel.config-changed', { plugin: 'logins', path: 'logins/work.yaml' }));
    await settle();
    await interact(() => reads[1]?.reject(new Error('the machine did not answer')));
    await settle();

    expect(mounted.container.querySelector('[data-login-file-notice]')?.textContent).toContain(
      'A change waits for your yes',
    );
    await mounted.unmount();
  });
});
