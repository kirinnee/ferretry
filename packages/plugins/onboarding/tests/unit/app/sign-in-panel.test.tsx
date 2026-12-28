/**
 * THE "SIGN IN" PANEL OF THE SETUP: a ticked tool that has no sign-in of its own here (Kiro, OpenCode, ...) still gets a way to sign in,
 * Logins' add-login panel locked to ITS keys, and is never a row with nothing under it.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, noteClientDaemon } from '@ferretry/app/testing';
import type { StepHost } from '@ferretry/kernel/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { createSignInPanel } from '../../../app/features/sign-in/sign-in-panel.tsx';

ensureDom();
let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

const step = {
  ready: () => undefined,
  notNeeded: () => undefined,
  skip: () => undefined,
  done: () => undefined,
  segment: { agentsOn: 'kiro' },
  remember: () => undefined,
  commit: () => undefined,
  act: () => undefined,
  busy: () => undefined,
} as unknown as StepHost;

const settle = (): Promise<void> =>
  interact(async () => {
    for (let turn = 0; turn < 10; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
  });

describe('the sign-in panel of the setup', () => {
  it('gives a ticked tool that has no sign-in of its own the add-login panel locked to its keys', async () => {
    const client = {
      call: async (route: string) => {
        if (route === 'GET /v1/onboarding')
          return {
            steps: [],
            complete: false,
            setUp: false,
            harnesses: [
              { key: 'kiro', label: 'Kiro', install: { found: true, version: '1.0.0' }, accepts: ['api-key'] },
            ],
          };
        if (route === 'GET /v1/logins') return { format: 1, machine: 'fixture', logins: [] };
        throw new Error(`unexpected ${route}`);
      },
      subscribe: () => () => undefined,
    } as unknown as PluginClient;
    noteClientDaemon(client, 'd1');
    const Panel = createSignInPanel(client);
    view = await mount(<Panel step={step} {...({} as never)} />);
    await settle();
    // A keys-only tool opens its row on one quiet press, "Add a key"; the keys panel is what that press shows.
    await interact(() => view?.container.querySelector<HTMLElement>('[data-sign-in-way="key"]')?.click());
    await settle();
    const keys = view.container.querySelector('[data-sign-in-keys="kiro"]');
    if (keys === null) throw new Error(view.container.innerHTML.slice(0, 2500));
    expect(keys).not.toBeNull();
  });
});
