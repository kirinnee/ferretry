/**
 * DELETE A PROFILE A RUNTIME USES, over a real daemon: what the dialog says before the press is what the files hold after it.
 * The picker is not touched, as a person in a hurry does it: the runtime then moves to Ferretry's own profile, which is saved
 * as a copy that holds one model, and that model was another (and a dearer) one with no word about it.
 *
 * The REAL composed Runtimes daemon over a temp config folder, the REAL Profiles page over its HTTP surface. Fake values only.
 */
import { afterAll, afterEach, describe, expect, it } from 'bun:test';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { DaemonImplementation } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { LoginListSchema, ModelCatalogSourcesSchema } from '@ferretry/plugin-logins/contract';
import {
  fakeLoginChanges,
  fakeLoginEnvImport,
  fakeLogins,
  sampleLogin,
} from '@ferretry/plugin-logins/contract/testing';
import { createElement } from 'react';
import { ProfilesTab } from '../../../app/features/fleet/profiles/profiles-tab.tsx';
import { MODEL_SET_ITEMS, modelWords, PROFILE_ITEMS, RUNTIME_ITEMS } from '../../../contract/index.ts';
import { hostAssembly, runtimesDaemon } from '../../../daemon/index.ts';
import { settingsOwners } from '../../support/settings-owners.ts';
import { cleanupWorlds, fleetWorld } from '../../unit/support/fleet-world.ts';

afterEach(cleanupWorlds);

// The DOM replaces the global `fetch`, `Response` and the rest; they are put back for the files after this one (see
// `new-ferret-picker.test.tsx`).
const NETWORK = ['fetch', 'Request', 'Response', 'Headers', 'WebSocket', 'AbortController', 'AbortSignal'] as const;
const natives = NETWORK.map(name => [name, Reflect.get(globalThis, name)] as const);
const { interact, mount } = await import('../../unit/support/dom.ts');
const { chooseStarting } = await import('../../unit/support/select-box.ts');
afterAll(() => {
  for (const [name, native] of natives) Reflect.set(globalThis, name, native);
});

const MODELS = [
  { id: 'claude-opus-5-6', label: 'Opus 5.6', tier: 'best', default: true, efforts: ['high'] },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', tier: 'balanced', efforts: [] },
];
const SOURCES = ModelCatalogSourcesSchema.parse({
  catalogs: {
    anthropic: {
      id: 'anthropic',
      origin: 'built-in',
      label: 'Anthropic',
      docs: 'https://example.invalid/anthropic',
      verified: '2027-01-01',
      claude: { models: MODELS },
    },
  },
  presets: [],
});

const COPY = 'ferretry-claude-pinned-claude-opus-5-6';
/** The red button of the Delete panel; the profile's own editor on the same page has a Save button of its own. */
const DELETE = '[data-change-submit][data-variant="danger"]';
const CONFIG = {
  runtimes: { everyday: { login: 'claude-you', profile: 'thrifty' } },
  profiles: { thrifty: { contents: ['modelSets/thrifty'] }, tidy: { contents: ['modelSets/tidy'] } },
  'model-sets': {
    thrifty: { models: ['claude-sonnet-5-5'], default: 'claude-sonnet-5-5' },
    tidy: { models: ['claude-sonnet-5-5'], default: 'claude-sonnet-5-5' },
  },
};

async function world(config: Readonly<Record<string, unknown>> = CONFIG) {
  const fleet = await fleetWorld();
  const logins = fakeLogins([sampleLogin('claude-you', { store: 'ferretry' })]);
  logins.setModelSources(SOURCES);
  let kernel: KernelPorts | undefined;
  const daemon = runtimesDaemon(ctx =>
    hostAssembly({ ...ctx, kernel: { ...ctx.kernel, roots: fleet.roots } } as never),
  );
  const host = await testHost({
    executables: ['/fixture/bin/claude', '/fixture/bin/codex'],
    searchPath: '/fixture/bin',
    spawn: () => ({ code: 0, stdout: '', stderr: '' }) as never,
    plugins: [
      ...settingsOwners(),
      {
        ...daemon,
        build(ctx) {
          kernel = ctx.kernel;
          return daemon.build!(ctx as never);
        },
      } as DaemonImplementation<any>,
    ],
    fakes: {
      ferrets: new FakeFerrets(),
      logins,
      loginChanges: fakeLoginChanges(),
      loginEnvImport: fakeLoginEnvImport(),
      vault: new FakeVault(),
    },
    gate: Object.assign(new StandInAdmission(() => ownerStanding()), { judgeConfigWrite: () => 'apply' as const }),
    config,
    ownerHome: fleet.person,
  });
  const client = {
    call: async <Answer,>(
      route: string,
      init: { params?: Record<string, string>; query?: Record<string, string>; body?: unknown } = {},
    ): Promise<Answer> => {
      const [method = 'GET', template = ''] = route.split(' ');
      if (route === 'GET /v1/logins') return LoginListSchema.parse(await logins.list()) as Answer;
      const path = template.replace(/:(\w+)/gu, (_, name: string) => init.params?.[name] ?? '');
      const answer = await host.request(method, path, {
        ...(init.query === undefined ? {} : { query: init.query }),
        ...(init.body === undefined ? {} : { body: init.body }),
      });
      if (answer.status >= 400) {
        const body = answer.json<{ error?: string; message?: string; code?: string }>();
        throw Object.assign(new Error(body.message ?? body.error ?? `${route} answered ${answer.status}`), {
          status: answer.status,
          code: body.code,
          body,
        });
      }
      return answer.json<Answer>();
    },
  };
  const item = (items: unknown, name: string) =>
    kernel?.config.collection(items as never).get(name) as Record<string, unknown> | undefined;
  return {
    host,
    client,
    /** What the runtime's own file says now: its profile, whether that profile exists, and the model it starts on. */
    file: () => {
      const profile = item(RUNTIME_ITEMS, 'everyday')?.profile as string;
      const contents = (item(PROFILE_ITEMS, profile)?.contents ?? []) as readonly string[];
      const set = contents.find(layer => layer.startsWith('modelSets/'))?.slice('modelSets/'.length) ?? '';
      return {
        profile,
        exists: item(PROFILE_ITEMS, profile) !== undefined,
        model: item(MODEL_SET_ITEMS, set)?.default as string | undefined,
      };
    },
  };
}

const settle = async (times = 30): Promise<void> => {
  for (let index = 0; index < times; index += 1) await interact(() => new Promise(resolve => setTimeout(resolve, 25)));
};

/** Opens the profile's page and its Delete panel. */
async function deleting(client: unknown, name: string) {
  window.history.replaceState(null, '', '/d/d1/settings/runtimes/profiles');
  const mounted = await mount(
    createElement(ProfilesTab, {
      client,
      machineName: 'made-up-box',
      machine: undefined,
      online: true,
      checking: false,
      onRetry: () => undefined,
    } as never),
  );
  const root = mounted.container;
  const press = async (selector: string): Promise<void> => {
    const target = root.querySelector<HTMLElement>(selector);
    if (target === null) throw new Error(`missing ${selector}: ${root.textContent ?? ''}`);
    await interact(() => target.click());
    await settle();
  };
  await settle();
  await press(`[data-profile-row="${name}"]`);
  await press('[data-profile-delete]');
  const text = (selector: string): string => root.querySelector(selector)?.textContent ?? '';
  return { mounted, root, press, text };
}

describe('Delete profile says what happens to the runtime on it', () => {
  it('with the picker untouched: the profile and the model it says are the ones in the files afterwards', async () => {
    const { host, client, file } = await world();
    try {
      const page = await deleting(client, 'thrifty');
      expect(page.text('[data-profile-switch]')).toContain('ferretry-claude');
      const said = page.text('[data-profile-delete-consequences]');
      await page.press(DELETE);
      expect(page.text('[data-profiles-saved]')).toBe('Deleted profile thrifty.');

      const now = file();
      expect(now).toEqual({ profile: COPY, exists: true, model: 'claude-opus-5-6' });
      expect(said).toContain(`It is called ${now.profile}.`);
      expect(said).toContain(`will start on ${modelWords(now.model as string, MODELS)}. Now they start on Sonnet 5.5.`);
      await page.mounted.unmount();
    } finally {
      await host.stop();
    }
  });

  it('with a profile chosen by hand: the same', async () => {
    const { host, client, file } = await world();
    try {
      const page = await deleting(client, 'thrifty');
      await chooseStarting(page.root.querySelector('[data-profile-switch]') as Element, 'tidy');
      await settle();
      const said = page.text('[data-profile-delete-consequences]');
      await page.press(DELETE);

      expect(file()).toEqual({ profile: 'tidy', exists: true, model: 'claude-sonnet-5-5' });
      expect(said).toContain('Switches 1 runtime to tidy.');
      expect(said).toContain('start on Sonnet 5.5, as before.');
      expect(said).not.toContain('copy');
      await page.mounted.unmount();
    } finally {
      await host.stop();
    }
  });

  it('with a file of the copy’s name that somebody wrote another model into: that file is kept, and its model is said', async () => {
    const { host, client, file } = await world({
      ...CONFIG,
      profiles: { ...CONFIG.profiles, [COPY]: { contents: ['modelSets/tidy'] } },
    });
    try {
      const page = await deleting(client, 'thrifty');
      const said = page.text('[data-profile-delete-consequences]');
      await page.press(DELETE);

      expect(file()).toEqual({ profile: COPY, exists: true, model: 'claude-sonnet-5-5' });
      expect(said).toContain('start on Sonnet 5.5, as before.');
      expect(said).toContain(`goes to ${COPY}, the copy of ferretry-claude that is already there.`);
      await page.mounted.unmount();
    } finally {
      await host.stop();
    }
  });

  it('refuses it for a copy that another computer brought and that holds more, too', async () => {
    const { host, client, file } = await world({
      ...CONFIG,
      runtimes: { everyday: { login: 'claude-you', profile: COPY } },
      profiles: { ...CONFIG.profiles, [COPY]: { contents: ['modelSets/tidy'], clonedFromKey: 'other-computer' } },
    });
    try {
      const page = await deleting(client, COPY);
      const button = page.root.querySelector<HTMLButtonElement>(DELETE);
      if (button?.disabled === false) await page.press(DELETE);
      expect(file()).toEqual({ profile: COPY, exists: true, model: 'claude-sonnet-5-5' });
      expect(page.text('[data-change-refusal]')).toContain('nothing would change. Pick another profile.');
      await page.mounted.unmount();
    } finally {
      await host.stop();
    }
  });

  it('looking through the picks takes one place for a waiting change, so the next change is not refused', async () => {
    const { host, client } = await world();
    const stage = async (change: unknown): Promise<{ id: string }> =>
      await client.call('POST /v1/runtimes/proposals', { body: { change } });
    try {
      for (let pick = 0; pick < 10; pick += 1)
        await stage({
          kind: 'profile.remove',
          name: 'thrifty',
          switchRuntimesTo: pick % 2 === 0 ? 'tidy' : 'ferretry-claude',
        });
      expect((await stage({ kind: 'runtime.rename', name: 'everyday', to: 'Daily' })).id).toStartWith('fy_fprop_');
    } finally {
      await host.stop();
    }
  });

  it('never leaves the runtime on the profile that was deleted: the copy it would get again is refused, and nothing moves', async () => {
    const { host, client, file } = await world();
    try {
      const first = await deleting(client, 'thrifty');
      await first.press(DELETE);
      await first.mounted.unmount();

      const again = await deleting(client, COPY);
      expect(again.text('[data-profile-switch]')).toContain('ferretry-claude');
      const button = again.root.querySelector<HTMLButtonElement>(DELETE);
      if (button?.disabled === false) await again.press(DELETE);
      expect(file()).toEqual({ profile: COPY, exists: true, model: 'claude-opus-5-6' });
      expect(again.text('[data-change-refusal]')).toContain('nothing would change. Pick another profile.');
      await again.mounted.unmount();
    } finally {
      await host.stop();
    }
  });
});
