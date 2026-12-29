/**
 * THE "SIGN IN" PANEL OF THE SETUP: a ticked tool that has no sign-in of its own here (Kiro, OpenCode, ...) still gets a way to sign in,
 * Logins' add-login panel locked to ITS keys, and is never a row with nothing under it.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, noteClientDaemon, WithSlotPanels } from '@ferretry/app/testing';
import type { StepHost } from '@ferretry/kernel/contract';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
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

const props = { step } as unknown as PanelProps;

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
    view = await mount(<Panel {...props} />);
    await settle();
    // A keys-only tool opens its row on one quiet press, "Add a key"; the keys panel is what that press shows.
    await interact(() => view?.container.querySelector<HTMLElement>('[data-sign-in-way="key"]')?.click());
    await settle();
    const keys = view.container.querySelector('[data-sign-in-keys="kiro"]');
    expect(keys).not.toBeNull();
  });

  it('gives a tool whose own plugin signs in (Kiro) that plugin’s panel, and its keys on "Use a key instead"', async () => {
    let reads = 0;
    const client = {
      call: async (route: string) => {
        if (route === 'GET /v1/onboarding') {
          reads += 1;
          return {
            steps: [],
            complete: false,
            setUp: false,
            harnesses: [
              {
                key: 'kiro',
                label: 'Kiro',
                install: { found: true, version: '3.11.1' },
                accepts: ['api-key'],
                ownSignIn: true,
              },
            ],
          };
        }
        if (route === 'GET /v1/logins') return { format: 1, machine: 'fixture', logins: [] };
        throw new Error(`unexpected ${route}`);
      },
      subscribe: () => () => undefined,
    } as unknown as PluginClient;
    noteClientDaemon(client, 'd1');
    const Panel = createSignInPanel(client);
    const own = {
      plugin: 'kiro',
      id: 'sign-in',
      view: (given: Readonly<Record<string, unknown>>) => (
        <>
          <button type="button" data-fake-done="" onClick={given.onSignedIn as () => void} />
          <button type="button" data-fake-key="" onClick={given.onUseKey as () => void} />
        </>
      ),
    };
    view = await mount(
      <WithSlotPanels slots={{ settings: [own] }}>
        <Panel {...props} />
      </WithSlotPanels>,
    );
    await settle();
    const at = (name: string) => view?.container.querySelector<HTMLElement>(name) ?? null;
    // Drawn as the row opens: no press comes before it, and the page draws no key button of its own beside it.
    expect(at('[data-sign-in-own="kiro"] [data-fake-done]')).not.toBeNull();
    expect(at('[data-sign-in-way="key"]')).toBeNull();
    const before = reads;
    await interact(() => at('[data-fake-done]')?.click());
    await settle();
    expect(reads).toBe(before + 1);
    await interact(() => at('[data-fake-key]')?.click());
    await settle();
    expect(at('[data-sign-in-keys="kiro"]')).not.toBeNull();
    await interact(() => at('[data-sign-in-way="sign-in"]')?.click());
    await settle();
    expect(at('[data-sign-in-own="kiro"]')).not.toBeNull();
  });
});
