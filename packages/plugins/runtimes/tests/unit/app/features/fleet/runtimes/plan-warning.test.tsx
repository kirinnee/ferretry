/**
 * A maker's coding plan that does not list an agent is SAID, never stopped: one plain line where a person picks the account with the
 * agent (Add runtime, "Use it with") and at the runtime's own page under the account. The rule is Logins' `plan-rules.ts`; these rows
 * only prove the three pages draw what it says, and that the button works all the same. Every key and address here is made up.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { RuntimeCatalogSchema, type MachineView } from '../../../../../../contract/index.ts';
import { AddRuntime } from '../../../../../../app/features/fleet/runtimes/add-runtime.tsx';
import { RuntimesTab } from '../../../../../../app/features/fleet/runtimes/runtimes-tab.tsx';
import type { MachineData } from '../../../../../../app/features/fleet/runtimes/machine-data.ts';
import { useAccountChanges } from '../../../../../../app/features/fleet/shell/apply-change-panel.tsx';
import { AccountUses } from '../../../../../../app/views/account-uses.tsx';
import { interact, type Mounted, mount, must } from '../../../../support/dom.ts';
import { credential, DATA, machine, READS, RUNTIMES, runtime, scripted } from '../account-support.ts';
import { credentialsOf } from './support-b.ts';

const mounted: Mounted[] = [];
beforeEach(() => {
  window.history.pushState({}, '', '/d/d1/settings/runtimes/runtimes');
});
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
  window.location.hash = '';
  window.history.pushState({}, '', '/');
});

const GLM_LINE =
  'Z.ai allows this plan only in Claude Code, Codex, OpenCode and other tools on its list. Used here, Z.ai may block your account.';
const QWEN_LINE =
  'Alibaba allows this plan only in Claude Code, OpenCode and other coding tools on its list. Used here, Alibaba may block your key.';

/** An environment login made from a preset, at an address, that these agents can all run. */
const plan = (id: string, preset: string, address: string) =>
  credential({
    id,
    harness: 'claude-code',
    harnesses: ['claude-code', 'opencode', 'copilot'],
    store: 'environment',
    environment: {
      preset: { id: preset, label: preset, docs: 'https://example.test/plan' },
      variables: [
        { name: 'ANTHROPIC_BASE_URL', kind: 'plain', value: address },
        { name: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret', secrets: ['MADE_UP_KEY'], set: true },
      ],
      quotaSource: 'none',
      missingSecrets: [],
      test: { available: false, reason: 'No test.' },
    },
  });

const GLM = plan('glm-plan', 'zai-glm', 'https://api.z.ai/api/anthropic');
const QWEN = plan('qwen-plan', 'qwen-coding-plan', 'https://coding-intl.dashscope.aliyuncs.com/apps/anthropic');
const OWN = plan('own-gateway', 'zai-glm', 'https://gateway.example.test/anthropic');

const TOOLS: MachineView = machine({
  tools: [
    { harness: 'claude-code', label: 'Claude Code', installed: true, command: '/usr/local/bin/claude' },
    { harness: 'opencode', label: 'OpenCode', installed: true, command: '/usr/local/bin/opencode' },
    { harness: 'copilot', label: 'GitHub Copilot', installed: true, command: '/usr/local/bin/copilot' },
  ],
});

const dataOf = (login: Record<string, unknown>): MachineData => ({
  ...DATA,
  credentials: credentialsOf(login),
  runtimes: { ...DATA.runtimes, runtimes: [] },
});

/** Add runtime opened on this agent and account. */
const addOn = async (login: Record<string, unknown>, on: string) => {
  const data = dataOf(login);
  const client = scripted(READS(data), []);
  function Host() {
    const changes = useAccountChanges({ client });
    return (
      <AddRuntime
        data={data}
        reload={async () => data}
        changes={changes}
        machine={TOOLS}
        machineName="studio-mac"
        online
        on={on}
        onFinish={() => undefined}
      />
    );
  }
  const view = await mount(<Host />);
  mounted.push(view);
  await interact(async () => {
    for (let turn = 0; turn < 6; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
  return view;
};

const said = (container: ParentNode): string[] =>
  [...container.querySelectorAll('[data-plan-warning]')].map(line => line.textContent ?? '');

describe('Add runtime', () => {
  it('says the plan’s line once the account and an agent it does not list stand: GLM + Copilot, Qwen + Copilot', async () => {
    expect(said((await addOn(GLM, 'copilot:glm-plan')).container)).toEqual([GLM_LINE]);
    expect(said((await addOn(QWEN, 'copilot:qwen-plan')).container)).toEqual([QWEN_LINE]);
  });

  it('says nothing for an agent on the list, an own address, or a key that is no plan, and the button works all the same', async () => {
    expect(said((await addOn(GLM, 'opencode:glm-plan')).container)).toEqual([]);
    expect(said((await addOn(GLM, 'claude-code:glm-plan')).container)).toEqual([]);
    expect(said((await addOn(OWN, 'copilot:own-gateway')).container)).toEqual([]);
    const warned = await addOn(GLM, 'copilot:glm-plan');
    const button = must(warned.container.querySelector<HTMLButtonElement>('[data-change-submit]'), 'the Add button');
    expect(button.disabled).toBe(false);
  });
});

describe('an account’s page: Use it with', () => {
  const draw = async (login: Record<string, unknown>, lines: Record<string, string> | undefined) => {
    // An agent is offered for an account when the machine has a model for it on that account.
    const withModels = machine({
      tools: TOOLS.tools,
      nativeModels: ['opencode', 'copilot'].map(harness => ({
        login: String(login['id']),
        harness,
        models: ['glm-5.4'],
      })),
    });
    const view = await mount(
      <AccountUses
        machine={withModels}
        runtimes={[]}
        loginId={String(login['id'])}
        name="Plan"
        harnesses={['claude-code', 'opencode', 'copilot']}
        planLines={lines}
      />,
    );
    mounted.push(view);
    return view;
  };

  it('draws the line under the agent it is about and under no other, and leaves Add as it was', async () => {
    const view = await draw(GLM, { copilot: GLM_LINE });
    expect(said(view.container)).toEqual([GLM_LINE]);
    const row = must(view.container.querySelector('[data-login-use-it-with-agent="copilot"]'), 'the Copilot row');
    expect(row.querySelector('[data-plan-warning]')?.textContent).toBe(GLM_LINE);
    expect(view.container.querySelector('[data-login-use-it-with-agent="opencode"] [data-plan-warning]')).toBeNull();
    expect(row.querySelector('a[aria-label="Add GitHub Copilot with this account"]')).not.toBeNull();
  });

  it('draws no line when there are none', async () => {
    expect(said((await draw(GLM, undefined)).container)).toEqual([]);
  });
});

describe('a runtime’s own page, under the account', () => {
  const pageOf = async (login: Record<string, unknown>, harness: string, more: Record<string, unknown> = {}) => {
    const made = runtime({
      name: 'plan-agent',
      harness: harness as 'copilot',
      credential: { id: String(login['id']), store: 'environment', label: 'Plan', status: 'ready' },
    });
    const data: MachineData = {
      ...DATA,
      credentials: credentialsOf(login),
      runtimes: RuntimeCatalogSchema.parse({ ...RUNTIMES, runtimes: [made] }),
    };
    window.location.hash = '#machines/studio-mac/runtimes/plan-agent';
    const view = await mount(
      <RuntimesTab
        client={scripted({ ...READS(data), ...more }, [])}
        machineName="studio-mac"
        machine={TOOLS}
        online
        checking={false}
        onRetry={() => undefined}
      />,
    );
    mounted.push(view);
    await interact(async () => {
      for (let turn = 0; turn < 4; turn += 1) await new Promise(resolve => setImmediate(resolve));
    });
    return view;
  };

  it('says the line for Copilot on a GLM plan, and not for OpenCode on it', async () => {
    const warned = await pageOf(GLM, 'copilot');
    expect(warned.container.querySelector('[data-runtime-page="plan-agent"]')).not.toBeNull();
    expect(said(warned.container)).toEqual([GLM_LINE]);
    expect(said((await pageOf(GLM, 'opencode')).container)).toEqual([]);
  });

  it('says under the account that the quota could not be read', async () => {
    const unread = {
      'GET /v1/usage': () => {
        throw new Error('unreachable');
      },
    };
    const view = await pageOf(GLM, 'opencode', unread);
    expect(view.container.querySelector('[data-runtime-quota-unread]')?.textContent).toContain('Quota could not be read');
    const read = { 'GET /v1/usage': { stale: false, accounts: [] } };
    const fine = await pageOf(GLM, 'opencode', read);
    expect(fine.container.querySelector('[data-runtime-quota-unread]')).toBeNull();
  });
});
