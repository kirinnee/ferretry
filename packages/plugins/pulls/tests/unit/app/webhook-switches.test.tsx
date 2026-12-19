import { describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import type { ListClient } from '../../../app/features/list/api.ts';
import { RECONNECT_WORDS, WebhookSwitches } from '../../../app/features/list/webhook-switches.tsx';
import { NO_TUNNEL_SENTENCE, type WebhookOverview, type WebhookRepoStatus } from '../../../contract/index.ts';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const repoStatus = (over: Partial<WebhookRepoStatus>): WebhookRepoStatus => ({
  project: PROJECT,
  owner: 'octo',
  repo: 'widgets',
  state: 'off',
  message: 'Instant updates are off; polling still works.',
  ...over,
});

interface Call {
  route: string;
  init: { params?: Record<string, string>; body?: unknown } | undefined;
}

function fake(repos: () => WebhookRepoStatus[], put: (call: Call) => unknown = () => repoStatus({ state: 'on' })) {
  const calls: Call[] = [];
  const client: ListClient = {
    call: (async (route: string, init?: Call['init']) => {
      calls.push({ route, init });
      if (route === 'GET /v1/pulls/webhook')
        return { reachable: true, message: 'ok', repos: repos() } satisfies WebhookOverview;
      if (route === 'PUT /v1/pulls/webhook/:project/:repo') return put({ route, init });
      throw new Error(`unexpected ${route}`);
    }) as ListClient['call'],
  };
  return { client, calls };
}

const shown = async (mounted: Mounted, selector: string): Promise<void> =>
  await settleUntil(() => mounted.container.querySelector(selector) !== null, selector, interact);
const click = async (element: Element): Promise<void> => {
  await interact(() => element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })));
};

describe('Instant updates (webhook), per repository', () => {
  it('no tunnel: the switch is off and disabled, with the one sentence', async () => {
    const { client } = fake(() => [repoStatus({ state: 'needs_tunnel', message: NO_TUNNEL_SENTENCE })]);
    const mounted = await mount(<WebhookSwitches client={client} project={PROJECT} />);
    await shown(mounted, '[data-pulls-webhook-switch]');
    const box = must(mounted.container.querySelector<HTMLInputElement>('[data-pulls-webhook-switch]'), 'switch');
    expect(box.disabled).toBe(true);
    expect(box.checked).toBe(false);
    expect(mounted.container.textContent).toContain('Instant updates (webhook)');
    expect(mounted.container.textContent).toContain(NO_TUNNEL_SENTENCE);
    await mounted.unmount();
  });

  it('missing scope: the daemon sentence plus where to reconnect, and it says that is a wider consent', async () => {
    const { client } = fake(() => [
      repoStatus({ state: 'needs_scope', message: 'Instant updates need permission to manage webhooks.' }),
    ]);
    const mounted = await mount(<WebhookSwitches client={client} project={PROJECT} />);
    await shown(mounted, '[data-pulls-webhook-state="needs_scope"]');
    expect(mounted.container.textContent).toContain('need permission to manage webhooks');
    expect(mounted.container.textContent).toContain(RECONNECT_WORDS);
    expect(RECONNECT_WORDS).toContain('wider consent');
    await mounted.unmount();
  });

  it('turning it on sends one PUT for that repository; a not-admin answer is drawn as the daemon worded it', async () => {
    const admin = 'GitHub says this account is not an admin of that repository, so it cannot add a webhook.';
    const { client, calls } = fake(
      () => [repoStatus({})],
      () => repoStatus({ state: 'needs_admin', message: admin }),
    );
    const mounted = await mount(<WebhookSwitches client={client} project={PROJECT} />);
    await shown(mounted, '[data-pulls-webhook-switch]');
    await click(must(mounted.container.querySelector('[data-pulls-webhook-switch]'), 'switch'));
    await settleUntil(() => mounted.container.textContent?.includes(admin) === true, 'admin sentence', interact);
    const put = calls.find(call => call.route.startsWith('PUT'));
    expect(put?.init).toEqual({ params: { project: PROJECT, repo: 'octo~widgets' }, body: { enabled: true } });
    await mounted.unmount();
  });

  it('a repository that is on shows checked, and switching off sends enabled: false', async () => {
    const { client, calls } = fake(
      () => [repoStatus({ state: 'on', message: 'Instant updates are on for this repository.' })],
      () => repoStatus({}),
    );
    const mounted = await mount(<WebhookSwitches client={client} project={PROJECT} />);
    await shown(mounted, '[data-pulls-webhook-switch]');
    const box = must(mounted.container.querySelector<HTMLInputElement>('[data-pulls-webhook-switch]'), 'switch');
    expect(box.checked).toBe(true);
    await click(box);
    await settleUntil(() => calls.some(call => call.route.startsWith('PUT')), 'put', interact);
    expect(calls.find(call => call.route.startsWith('PUT'))?.init?.body).toEqual({ enabled: false });
    await mounted.unmount();
  });

  it('draws nothing when the daemon cannot say (polling still works), and other projects are left out', async () => {
    const { client } = fake(() => [repoStatus({ project: '22222222-2222-4222-8222-222222222222' })]);
    const mounted = await mount(<WebhookSwitches client={client} project={PROJECT} />);
    await interact(async () => {});
    expect(mounted.container.querySelector('[data-pulls-webhooks]')).toBeNull();
    await mounted.unmount();
  });
});
