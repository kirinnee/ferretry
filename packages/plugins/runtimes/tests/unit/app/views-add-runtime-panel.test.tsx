import { afterEach, describe, expect, it } from 'bun:test';
import type { PanelProps } from '@ferretry/kernel/manifest';
import { createAddRuntimePanel } from '../../../app/views/add-runtime-panel.tsx';
import type { LiveRuntimesClient } from '../../../app/lib/client.ts';
import { interact, type Mounted, mount, must } from '../support/dom.ts';
import { type Call, CHANGE_ID, READS, scripted, stagedFrom, APPLIED } from './features/fleet/account-support.ts';

/** The Add runtime form as a panel another page places: no title, no back button, and `onMade` is how it says it is done. */
const mounted: Mounted[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
  window.history.pushState({}, '', '/');
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 12; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};

const clientOf = (routes: Record<string, unknown>, calls: Call[] = []): LiveRuntimesClient =>
  ({ ...scripted(routes, calls), subscribe: () => () => undefined }) as unknown as LiveRuntimesClient;

const draw = async (client: LiveRuntimesClient, props: Record<string, unknown> = {}) => {
  const Panel = createAddRuntimePanel(client) as unknown as (props: PanelProps) => React.ReactNode;
  const view = await mount(<Panel {...({ subject: undefined, ...props } as PanelProps)} />);
  mounted.push(view);
  await settle();
  return view;
};

describe('the Add runtime panel', () => {
  it('says it is reading while the machine has not answered, then draws only the form', async () => {
    const client = { call: () => new Promise<never>(() => undefined), subscribe: () => () => undefined };
    const view = await draw(client as unknown as LiveRuntimesClient);
    expect(view.container.querySelector('[data-loading]')?.textContent).toBe('Reading your logins…');
    expect(view.container.querySelector('[data-add-runtime]')).toBeNull();
  });

  it('draws the form with no title and no way back, since the page that places it owns both', async () => {
    const view = await draw(clientOf(READS()));
    expect(view.container.querySelector('section[data-add-runtime]')).not.toBeNull();
    expect(view.container.querySelector('h3')).toBeNull();
    expect(view.container.querySelector('[data-page-back]')).toBeNull();
    expect(view.container.querySelector('[data-add-runtime-name]')).not.toBeNull();
  });

  it('opens on the agent its subject names, with that agent’s accounts', async () => {
    const view = await draw(clientOf(READS()), { subject: 'codex' });
    const row = must(view.container.querySelector<HTMLElement>('[data-add-runtime-account="codex"]'), 'the account');
    expect(row.textContent).toContain('ChatGPT');
    expect(row.querySelector<HTMLInputElement>('input')?.checked).toBe(true);
    expect(view.container.querySelector('[data-add-runtime-account="claude-personal"]')).toBeNull();
    // The agent is named by the subject, so it is not asked again.
    expect(view.container.querySelector('[data-add-runtime-harness]')).toBeNull();
  });

  it('tells the page which runtime it made when its ready page is left, and tells nobody when none is listening', async () => {
    const made: string[] = [];
    const routes = {
      ...READS(),
      'POST /v1/runtimes/proposals': (call: Call) => stagedFrom(call),
      [`POST /v1/runtimes/proposals/${CHANGE_ID}/apply`]: APPLIED,
    };
    const view = await draw(clientOf(routes), { onMade: (name: string) => made.push(name) });
    await interact(() => must(view.container.querySelector<HTMLElement>('[data-change-submit]'), 'submit').click());
    await settle();
    expect(made, 'the ready page stands first').toEqual([]);
    expect(view.container.querySelector('[data-add-runtime-done]')).not.toBeNull();
    await interact(() => must(view.container.querySelector<HTMLElement>('[data-add-runtime-finish]'), 'back').click());
    expect(made).toHaveLength(1);
    expect(made[0]).toMatch(/^claude-/u);

    const quiet = await draw(clientOf(routes));
    await interact(() => must(quiet.container.querySelector<HTMLElement>('[data-change-submit]'), 'submit').click());
    await settle();
    await interact(() => must(quiet.container.querySelector<HTMLElement>('[data-add-runtime-finish]'), 'back').click());
    expect(quiet.container.querySelector('[data-change-refusal]')).toBeNull();
  });

  it('says why when the machine cannot be read, and not that it is reading', async () => {
    const client = clientOf({ ...READS(), 'GET /v1/runtimes': new Error('no carrier') });
    const view = await draw(client);
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain('didn’t answer');
  });
});
