import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { WithSlotPanels } from '@ferretry/app/testing';
import { useState } from 'react';
import { LayeredProfileCatalogSchema, type MachineView } from '../../../../../../contract/index.ts';
import { AddRuntime } from '../../../../../../app/features/fleet/runtimes/add-runtime.tsx';
import type { MachineData } from '../../../../../../app/features/fleet/runtimes/machine-data.ts';
import { useAccountChanges } from '../../../../../../app/features/fleet/shell/apply-change-panel.tsx';
import { interact, type Mounted, mount as mountView } from '../../../../support/dom.ts';
import {
  type Call,
  CHANGE_ID,
  credential,
  DATA,
  machine,
  PROFILES,
  profile,
  READS,
  runtime,
  scripted,
  stagedFrom,
} from '../account-support.ts';
import { credentialsOf } from './support-b.ts';

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
});

/** A DeepSeek key that only OpenCode drives, and the one profile the machine has: pinned to a model set. */
const FRESH_LOGIN: MachineData = {
  ...DATA,
  credentials: credentialsOf(credential({ id: 'deepseek-key', harnesses: ['opencode'], store: 'environment' })),
  runtimes: { ...DATA.runtimes, runtimes: [] },
  profiles: LayeredProfileCatalogSchema.parse({
    ...PROFILES,
    profiles: [profile({ name: 'pinned', layers: ['modelSets/Claude models'], harnesses: [] })],
  }),
};

/** The machine with OpenCode registered, and what the daemon read for this login from OpenCode's own descriptor. */
const withNativeModels = (models: readonly string[]): MachineView =>
  machine({
    tools: [
      { harness: 'claude-code', label: 'Claude Code', installed: true, command: '/usr/local/bin/claude' },
      { harness: 'opencode', label: 'OpenCode', installed: true, command: '/usr/local/bin/opencode' },
    ],
    nativeModels: [{ login: 'deepseek-key', harness: 'opencode', models }],
  });

const mountFor = async (view: MachineView) => {
  const calls: Call[] = [];
  const client = scripted(
    { ...READS(FRESH_LOGIN), 'POST /v1/runtimes/proposals': (call: Call) => stagedFrom(call) },
    calls,
  );
  function Host() {
    const changes = useAccountChanges({ client });
    return (
      <AddRuntime
        data={FRESH_LOGIN}
        reload={async () => FRESH_LOGIN}
        changes={changes}
        machine={view}
        machineName="studio-mac"
        online
        onFinish={() => undefined}
      />
    );
  }
  const mountedView = await mountView(<Host />);
  mounted.push(mountedView);
  await interact(async () => {
    for (let turn = 0; turn < 6; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
  return { view: mountedView, calls };
};

/** What the form sends when it is pressed once, and the form's own view of the profile it will use. */
const addIt = async (view: Mounted, calls: Call[]): Promise<readonly Record<string, unknown>[]> => {
  await interact(async () => {
    view.container.querySelector<HTMLButtonElement>('[data-change-submit]')?.click();
    for (let turn = 0; turn < 6; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
  return calls
    .filter(call => call.route === 'POST /v1/runtimes/proposals')
    .map(call => (call.body as { change: Record<string, unknown> }).change);
};

describe('Add runtime: a first runtime on a native login (the daemon’s own eligibility)', () => {
  it('uses the existing profile when its pinned model is one the login offers, and makes no plain one', async () => {
    const { view, calls } = await mountFor(withNativeModels(['Sonnet 5.5']));
    // The one agent this key drives is not asked about: the form is already on it.
    expect(view.container.querySelector('[data-add-runtime-part="harness"]')).toBeNull();
    // One profile fits: there is nothing to choose, so the closed row only names it.
    expect(view.container.querySelector('[data-add-runtime-profile-select]')).toBeNull();
    expect(view.container.querySelector('[data-add-runtime-profile-only]')?.textContent).toBe('pinned');
    const sent = await addIt(view, calls);
    expect(sent).toMatchObject([
      { kind: 'runtime.put', credential: 'deepseek-key', profile: 'pinned', harness: 'opencode' },
    ]);
    expect(sent[0]).not.toHaveProperty('createPlainProfile');
  });

  it('makes a plain profile with the runtime when the pinned model is not one the login offers', async () => {
    const { view, calls } = await mountFor(withNativeModels(['deepseek/deepseek-v4-pro']));
    const sent = await addIt(view, calls);
    expect(sent).toMatchObject([
      {
        kind: 'runtime.put',
        credential: 'deepseek-key',
        profile: 'plain',
        harness: 'opencode',
        createPlainProfile: true,
      },
    ]);
  });

  it('offers the models the login has when the machine names them, and starts on none of them', async () => {
    const { view } = await mountFor(withNativeModels(['deepseek/deepseek-v4-pro', 'deepseek/deepseek-v4-flash']));
    const model = view.container.querySelector('[data-add-runtime-model-select]');
    expect(model).not.toBeNull();
    expect(model?.textContent).toContain('Pick it when I start a ferret');
    // With no model chosen the note does not say a model is started with.
    const note = view.container.querySelector('[data-add-runtime-model-note]')?.textContent ?? '';
    expect(note).toContain('asks which model when you start it');
    expect(note).not.toContain('starts with this model');
  });
});

/** Antigravity's own sign-in panel, as its plugin places it in the settings slot (a stand-in: the page draws whatever is placed). */
const FAKE_AGY_PANEL = {
  plugin: 'antigravity',
  id: 'sign-in',
  view: () => (
    <button type="button" data-fake-agy-sign-in="">
      Sign in with Google
    </button>
  ),
};

describe('Add runtime: a tool whose own CLI holds the machine’s sign-in (the machine’s signIn fact, no login record)', () => {
  const NO_LOGINS: MachineData = { ...FRESH_LOGIN, credentials: credentialsOf() };
  const tools = (signIn: boolean) => [
    { harness: 'claude-code', label: 'Claude Code', installed: true, command: '/usr/local/bin/claude' },
    {
      harness: 'antigravity',
      label: 'Antigravity',
      installed: true,
      command: '/home/me/.local/bin/agy',
      ...(signIn ? { signIn: 'machine' as const } : {}),
    },
  ];
  const mountMachine = async (
    view: MachineView,
    data: MachineData = NO_LOGINS,
    options: {
      readonly tool?: string;
      readonly after?: MachineData;
      readonly extra?: Record<string, unknown>;
      readonly panels?: boolean;
    } = {},
  ) => {
    const calls: Call[] = [];
    const client = scripted(
      {
        ...READS(data),
        'POST /v1/runtimes/proposals': (call: Call) => stagedFrom(call),
        ...options.extra,
      },
      calls,
    );
    function Host() {
      const changes = useAccountChanges({ client });
      const [shown, setShown] = useState(data);
      return (
        <AddRuntime
          data={shown}
          reload={async () => {
            setShown(options.after ?? data);
            return options.after ?? data;
          }}
          {...(options.tool === undefined ? {} : { on: options.tool })}
          changes={changes}
          machine={view}
          machineName="studio-mac"
          online
          onFinish={() => undefined}
        />
      );
    }
    const mountedView = await mountView(
      options.panels === true ? (
        <WithSlotPanels slots={{ settings: [FAKE_AGY_PANEL] }}>
          <Host />
        </WithSlotPanels>
      ) : (
        <Host />
      ),
    );
    mounted.push(mountedView);
    await interact(async () => {
      for (let turn = 0; turn < 6; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
    });
    return { view: mountedView, calls };
  };

  it('offers it with no login on the machine, says where the sign-in is, and sends no login record', async () => {
    const { view, calls } = await mountMachine(
      machine({
        tools: tools(true),
        nativeModels: [{ login: 'antigravity', harness: 'antigravity', models: ['gemini-3.8-flash'] }],
      }),
    );
    expect(view.container.querySelector('[data-add-runtime-no-logins]')).toBeNull();
    expect(view.container.querySelector('[data-add-runtime-account="antigravity"]')?.textContent).toContain(
      'Uses the sign-in this computer already has',
    );
    await interact(async () => {
      view.container.querySelector<HTMLButtonElement>('[data-change-submit]')?.click();
      for (let turn = 0; turn < 6; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
    });
    const sent = calls.filter(call => call.route === 'POST /v1/runtimes/proposals').map(call => call.body);
    expect(sent).toMatchObject([
      { change: { kind: 'runtime.put', credential: 'antigravity', harness: 'antigravity', create: true } },
    ]);
  });

  it('offers each own account of the tool beside this computer’s sign-in, by its name, and sends exactly the one that is picked', async () => {
    const account = (over: object) =>
      ({
        id: 'agy-work',
        harness: 'antigravity',
        tool: 'Antigravity',
        label: 'Work',
        signedIn: 'yes',
        ...over,
      }) as never;
    const { view, calls } = await mountMachine(
      machine({ tools: tools(true) }),
      { ...NO_LOGINS, accounts: [account({}), account({ id: 'agy-home', label: 'Home', signedIn: 'no' })] },
      { tool: 'antigravity', panels: true },
    );
    const row = (id: string) => view.container.querySelector<HTMLElement>(`[data-add-runtime-account="${id}"]`);
    expect(row('antigravity')?.textContent).toContain('Uses the sign-in this computer already has');
    expect(row('agy-work')?.textContent).toBe('WorkSigned in already');
    expect(row('agy-home')?.textContent).toBe('HomeSigned out');
    await interact(async () => {
      row('agy-work')?.querySelector('input')?.click();
      for (let turn = 0; turn < 6; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
    });
    const sent = await addIt(view, calls);
    expect(sent).toMatchObject([{ kind: 'runtime.put', credential: 'agy-work', harness: 'antigravity' }]);
  });

  it('is data-driven: the same tool without the machine fact is not offered, and one already holding a runtime is offered again for a second', async () => {
    const plain = await mountMachine(machine({ tools: tools(false) }), NO_LOGINS, { tool: 'antigravity' });
    expect(plain.view.container.querySelector('[data-add-runtime-no-logins]')).not.toBeNull();
    expect(plain.view.container.textContent).not.toContain('signed in on this machine');
    const held: MachineData = {
      ...NO_LOGINS,
      runtimes: { ...NO_LOGINS.runtimes, runtimes: [runtime({ name: 'agy', harness: 'antigravity' })] },
    };
    const once = await mountMachine(machine({ tools: tools(true) }), held);
    expect(once.view.container.querySelector('[data-add-runtime-no-logins]')).toBeNull();
    expect(once.view.container.querySelector('[data-add-runtime-account="antigravity"]')?.textContent).toContain(
      'Uses the sign-in this computer already has',
    );
  });

  it('says who shares the account when the machine sign-in already has a runtime, with a free name, and sends the second one', async () => {
    const held: MachineData = {
      ...NO_LOGINS,
      runtimes: {
        ...NO_LOGINS.runtimes,
        runtimes: [
          runtime({
            name: 'antigravity-plain',
            harness: 'antigravity',
            credential: { id: 'antigravity', store: 'host', label: "this computer's sign-in", status: 'checking' },
            profile: 'plain',
          }),
        ],
      },
    };
    const { view, calls } = await mountMachine(machine({ tools: tools(true) }), held, { tool: 'antigravity' });
    const line = view.container.querySelector('[data-add-runtime-shared-account]')?.textContent ?? '';
    expect(line).toMatch(/^antigravity-plain and .+ will both use this account and share its limits\.$/u);
    const name = view.container.querySelector<HTMLInputElement>('[data-add-runtime-name]')?.value ?? '';
    expect(name).toBe('antigravity-2');
    expect(line).toBe('antigravity-plain and antigravity-2 will both use this account and share its limits.');
    // It is two rows on one sign-in: nothing to ask, and the change names the same login, not a copy.
    const sent = await addIt(view, calls);
    expect(sent).toMatchObject([
      { credential: 'antigravity', harness: 'antigravity', create: true, label: 'antigravity-2' },
    ]);
  });

  it('says nothing of a shared account when the sign-in has no runtime yet, or the login is a key', async () => {
    const first = await mountMachine(machine({ tools: tools(true) }), NO_LOGINS, { tool: 'antigravity' });
    expect(first.view.container.querySelector('[data-add-runtime-shared-account]')).toBeNull();
  });

  const OTHER_LOGIN: MachineData = {
    ...NO_LOGINS,
    credentials: credentialsOf(credential({ id: 'deepseek-key', harnesses: ['opencode'], store: 'environment' })),
  };

  it('opens on the tool a link names, with its plain profile made for it, so Add runtime is one press', async () => {
    const { view, calls } = await mountMachine(machine({ tools: tools(true) }), OTHER_LOGIN, { tool: 'antigravity' });
    expect(view.container.querySelector('[data-add-runtime-account="antigravity"]')?.textContent).toContain(
      'Uses the sign-in this computer already has',
    );
    const sent = await addIt(view, calls);
    expect(sent).toMatchObject([{ credential: 'antigravity', harness: 'antigravity', createPlainProfile: true }]);
    // Not asked for: the same form opens on the first login.
    const plain = await mountMachine(machine({ tools: tools(true) }), OTHER_LOGIN);
    expect(
      plain.view.container.querySelector<HTMLInputElement>('[data-add-runtime-account="antigravity"] input')?.checked ??
        false,
    ).toBe(false);

    expect(await addIt(plain.view, plain.calls)).toEqual([]);
  });

  it('hands off to the tool’s own program for the machine sign-in once its runtime is made', async () => {
    const view = machine({ tools: tools(true) });
    const made = runtime({
      name: 'antigravity-plain',
      harness: 'antigravity',
      credential: { id: 'antigravity', store: 'host', status: 'ready' },
    });
    const { view: mounted_, calls } = await mountMachine(view, OTHER_LOGIN, {
      tool: 'antigravity',
      after: { ...OTHER_LOGIN, runtimes: { ...OTHER_LOGIN.runtimes, runtimes: [made] } },
      extra: {
        [`POST /v1/runtimes/proposals/${CHANGE_ID}/apply`]: {
          outcome: 'applied',
          apply: {
            outcome: 'committed',
            result: {
              accountCount: 1,
              operationCount: 1,
              manifestPath: '/m.json',
              prunedWrappers: [],
              sharedHistory: [],
            },
          },
        },
      },
    });
    const press = async (): Promise<void> => {
      await interact(async () => {
        mounted_.container.querySelector<HTMLButtonElement>('[data-change-submit]')?.click();
        for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
      });
    };
    await press();
    const sent = calls.filter(call => call.route === 'POST /v1/runtimes/proposals').map(call => call.body);
    expect(sent).toMatchObject([{ change: { harness: 'antigravity', createPlainProfile: true } }]);
    const note = mounted_.container.querySelector('[data-add-runtime-machine-sign-in]');
    expect(note?.textContent).toContain(
      'Antigravity signs in once on this computer. Not signed in yet? Sign in below.',
    );
  });

  describe('the tool’s own sign-in panel', () => {
    beforeEach(() => window.history.pushState({}, '', '/d/box/settings/runtimes'));
    afterEach(() => window.history.pushState({}, '', '/'));

    it('is drawn when Antigravity is picked, and the page never says it is signed in', async () => {
      const { view } = await mountMachine(machine({ tools: tools(true) }), NO_LOGINS, { panels: true });
      const slot = view.container.querySelector('[data-add-runtime-machine-sign-in-panel="antigravity"]');
      expect(slot?.querySelector('[data-fake-agy-sign-in]')).not.toBeNull();
      expect(view.container.textContent?.toLowerCase()).not.toContain('signed in');
    });

    it('is not drawn for a login that is not a machine sign-in', async () => {
      const { view } = await mountMachine(machine({ tools: tools(true) }), OTHER_LOGIN, { panels: true });
      expect(view.container.querySelector('[data-add-runtime-machine-sign-in-panel]')).toBeNull();
    });

    it('draws nothing when no plugin places the panel', async () => {
      const { view } = await mountMachine(machine({ tools: tools(true) }), NO_LOGINS);
      expect(view.container.querySelector('[data-fake-agy-sign-in]')).toBeNull();
    });
  });
});
