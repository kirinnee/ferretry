import { describe, expect, it } from 'bun:test';
import { noteClientDaemon, RouterProvider } from '@ferretry/app/testing';
import type { LoginEnvironment, LoginTestAct } from '../../../contract/index.ts';
import { LoginTest } from '../../../app/features/login-test.tsx';
import { interact, mount, must } from '../support/dom.ts';
import { type Call, scripted } from './support/client.ts';
import { EnvironmentSection } from './support/environment-section.tsx';

const TEST = 'POST /v1/logins/:loginId/test';

const passed = (spent: 'nothing' | 'one-token' = 'nothing') => ({
  loginId: 'zai-glm',
  ok: true,
  code: 'ok',
  message: 'The provider accepted this login.',
  spent,
  at: '2026-10-16T08:00:00.000Z',
});

const until = async (shown: () => boolean, what: string): Promise<void> => {
  for (let elapsed = 0; elapsed < 2_000 && !shown(); elapsed += 10)
    await interact(() => new Promise(resolve => setTimeout(resolve, 10)));
  if (!shown()) throw new Error(`never shown: ${what}`);
};

const click = async (element: Element | null, what: string): Promise<void> => {
  const target = must(element as HTMLElement | null, what);
  await interact(() => target.click());
};

const openTest = async (act: LoginTestAct, answer: unknown) => {
  const calls: Call[] = [];
  const client = scripted({ [TEST]: answer }, calls);
  const view = await mount(<LoginTest loginId="zai-glm" act={act} client={client} />);
  return { view, calls };
};

describe('LoginTest', () => {
  it('says why there is no Test when the login cannot be tested', async () => {
    const { view } = await openTest({ available: false, reason: 'Bedrock needs signing.' }, passed());
    expect(view.container.textContent).toBe('Bedrock needs signing.');
    await view.unmount();
  });

  it('sends a free Test at once and shows that it passed', async () => {
    const { view, calls } = await openTest({ available: true, spends: 'nothing', note: 'Free read.' }, passed());
    expect(view.container.textContent).toContain('Free read.');
    await click(view.container.querySelector('[data-login-test-run]'), 'Test');
    await until(() => view.container.querySelector('[data-login-test-result]') !== null, 'the result');
    expect(view.container.querySelector('[data-login-test-result]')?.textContent).toBe('Test passed — nothing spent.');
    expect(calls.map(call => call.body)).toEqual([{}]);
    await view.unmount();
  });

  it('asks before a one-token Test, sends nothing on Cancel, and consents on Send', async () => {
    const { view, calls } = await openTest(
      { available: true, spends: 'one-token', note: 'One token.' },
      { ...passed('one-token'), ok: false, code: 'rejected', message: 'The provider refused this key.' },
    );
    await click(view.container.querySelector('[data-login-test-run]'), 'Test');
    expect(view.container.querySelector('[data-login-test-consent]')?.textContent).toContain('one token');
    await click(view.container.querySelector('[data-login-test-cancel]'), 'Cancel');
    expect(view.container.querySelector('[data-login-test-consent]')).toBeNull();
    expect(calls).toHaveLength(0);
    await click(view.container.querySelector('[data-login-test-run]'), 'Test');
    await click(view.container.querySelector('[data-login-test-send]'), 'Send');
    await until(() => view.container.querySelector('[data-login-test-result]') !== null, 'the result');
    expect(view.container.querySelector('[data-login-test-result="rejected"]')?.textContent).toBe(
      'The provider refused this key.',
    );
    expect(calls.map(call => call.body)).toEqual([{ allowInference: true }]);
    await view.unmount();
  });

  it('says the daemon’s refusal when the Test could not run', async () => {
    const refusal = Object.assign(new Error('x'), {
      status: 409,
      code: 'logins_unavailable',
      message: 'Only a login made from environment variables has a Test.',
    });
    const { view } = await openTest({ available: true, spends: 'nothing', note: 'Free read.' }, refusal);
    await click(view.container.querySelector('[data-login-test-run]'), 'Test');
    await until(() => view.container.querySelector('[data-login-test-failure]') !== null, 'the failure');
    expect(view.container.querySelector('[data-login-test-failure]')?.textContent).toBe(
      'Only a login made from environment variables has a Test.',
    );
    await view.unmount();
  });
});

describe('LoginEnvironmentSection', () => {
  const secretRef = (name: string): string => `\${secret:${name}}`;
  const base: LoginEnvironment = {
    preset: { id: 'zai-glm', label: 'GLM / Z.ai', docs: 'https://docs.z.ai/devpack/tool/claude' },
    variables: [
      { name: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret', secrets: ['ZAI_API_KEY'], set: true },
      { name: 'ANTHROPIC_BASE_URL', kind: 'plain', value: 'https://api.z.ai/api/anthropic' },
      { name: 'ANTHROPIC_API_KEY', kind: 'plain', value: '' },
      { name: 'GATEWAY', kind: 'secret', secrets: ['GW_KEY'], set: false },
      { name: 'ODD_TOKEN', kind: 'hidden' },
    ],
    quotaSource: 'zai-coding-plan',
    missingSecrets: ['GW_KEY'],
    test: { available: true, spends: 'nothing', note: 'Reads your quota. Spends nothing.' },
  };

  it('shows plain values, secret NAMES with set ✓ or needs, the reference, the provider and what is missing', async () => {
    const view = await mount(
      <EnvironmentSection
        loginId="zai-glm"
        environment={{
          ...base,
          missingPreset: 'gone',
          cloudCredential: {
            reference: 'aws-profile:work',
            kind: 'aws-profile',
            sentence: 'Uses your AWS profile work on this machine. It is named here, never copied.',
            variable: 'AWS_PROFILE',
          },
          codexProvider: { id: 'kimi', name: 'Kimi', baseUrl: 'https://api.moonshot.ai/v1' },
        }}
        client={scripted({})}
        online
      />,
    );
    const c = view.container;
    const row = (name: string) => c.querySelector(`[data-login-variable="${name}"]`)?.textContent;
    expect(row('ANTHROPIC_AUTH_TOKEN')).toBe(`ANTHROPIC_AUTH_TOKEN ${secretRef('ZAI_API_KEY')} set ✓`);
    expect(row('ANTHROPIC_BASE_URL')).toBe('ANTHROPIC_BASE_URLhttps://api.z.ai/api/anthropic');
    expect(row('ANTHROPIC_API_KEY')).toBe('ANTHROPIC_API_KEY""');
    expect(row('GATEWAY')).toBe('GATEWAYneeds GW_KEY');
    expect(row('ODD_TOKEN')).toBe('ODD_TOKENhidden');
    expect(c.textContent).toContain('Made from GLM / Z.ai');
    expect(c.querySelector('[data-login-missing-preset]')?.textContent).toContain('Preset gone');
    expect(c.querySelector('[data-login-cloud]')?.textContent).toContain('aws-profile:work');
    expect(c.querySelector('[data-login-codex-provider]')?.textContent).toBe(
      'Codex model provider: Kimi · https://api.moonshot.ai/v1',
    );
    expect(c.querySelector('[data-login-needs]')?.textContent).toContain('needs: GW_KEY — add it');
    expect(c.querySelector('[data-login-test-run]')).not.toBeNull();
    await view.unmount();
  });

  it('opens Settings › Secrets of the same machine from the line that names the missing key', async () => {
    window.history.pushState({}, '', '/d/box/settings/logins/logins');
    const client = scripted({});
    noteClientDaemon(client, 'box');
    const view = await mount(
      <RouterProvider>
        <EnvironmentSection loginId="zai-glm" environment={base} client={client} online />
      </RouterProvider>,
    );
    const link = must(view.container.querySelector<HTMLAnchorElement>('a[data-login-secrets-link]'), 'the link');
    expect(link.textContent).toBe('add it in Settings › Secrets');
    expect(link.getAttribute('href')).toBe('/d/box/settings/vault/secrets');
    await click(link, 'the link');
    expect(window.location.pathname).toBe('/d/box/settings/vault/secrets');
    window.history.pushState({}, '', '/');
    await view.unmount();
  });

  it('leaves out what a login without a preset, reference or provider does not have', async () => {
    const view = await mount(
      <EnvironmentSection
        loginId="hand"
        environment={{
          variables: [],
          quotaSource: 'transcript-pricing',
          missingSecrets: ['A_KEY', 'B_KEY'],
          codexProvider: { id: 'ollama', name: 'ollama' },
          test: { available: false, reason: 'No preset.' },
        }}
        client={scripted({})}
        online={false}
      />,
    );
    const c = view.container;
    expect(c.textContent).not.toContain('Made from');
    expect(c.querySelector('[data-login-cloud]')).toBeNull();
    expect(c.querySelector('[data-login-codex-provider]')?.textContent).toBe('Codex model provider: ollama');
    expect(c.querySelector('[data-login-needs]')?.textContent).toContain('add them');
    expect(c.textContent).toContain('No preset.');
    await view.unmount();
  });
});
