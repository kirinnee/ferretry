import { describe, expect, it } from 'bun:test';
import { publishHeldFiles, requestOpens } from '@ferretry/app';
import { noteClientDaemon } from '@ferretry/app/testing';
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

  it('under the notice one Decide per Request opens it, and nothing sends to a settings page or a command', async () => {
    const { client, reads } = gatedStatus();
    const wired = live(client);
    noteClientDaemon(wired.client, 'notices-machine');
    const mounted = await mount(<LoginFileNotices client={wired.client} knownLogins={['work']} />);
    await interact(() => reads[0]?.resolve(answer('pending')));
    await settle();
    await interact(() => publishHeldFiles('notices-machine', new Map([['logins/work.yaml', 'A3']])));
    expect(mounted.container.querySelectorAll('[data-held-decide]')).toHaveLength(1);
    expect(mounted.container.textContent).not.toMatch(/Settings › Files|config confirm/u);
    await interact(() => mounted.container.querySelector<HTMLElement>('[data-held-decide-button]')?.click());
    expect(requestOpens.take('notices-machine')).toBe('A3');
    await interact(() => publishHeldFiles('notices-machine', undefined));
    await mounted.unmount();
  });

  it('keeps the notice already drawn when a re-read fails', async () => {
    const { client, reads } = gatedStatus();
    const wired = live(client);
    const mounted = await mount(<LoginFileNotices client={wired.client} knownLogins={['work']} />);
    await interact(() => reads[0]?.resolve(answer('pending')));
    await settle();
    expect(mounted.container.querySelector('[data-login-file-notice]')?.textContent).toContain('waits for your OK');

    await interact(() => wired.emit('kernel.config-changed', { plugin: 'logins', path: 'logins/work.yaml' }));
    await settle();
    await interact(() => reads[1]?.reject(new Error('the machine did not answer')));
    await settle();

    expect(mounted.container.querySelector('[data-login-file-notice]')?.textContent).toContain('waits for your OK');
    await mounted.unmount();
  });
});
