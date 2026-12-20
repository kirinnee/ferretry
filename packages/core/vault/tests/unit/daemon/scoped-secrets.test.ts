import { afterEach, describe, expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FerretsChanged } from '@ferretry/core-ferrets/contract';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { type TestHost, testHost } from '@ferretry/kernel/testing';
import {
  ChildEnvironmentPort,
  type FerretProjects,
  SecretResolverPort,
  SecretScopes,
  VaultPort,
} from '../../../contract/index.ts';
import vault from '../../../daemon/index.ts';

/**
 * Scopes through the REAL Vault: the project is Ferrets' word (a hook), each ferret resolves in its own scopes, and a
 * ferret's secrets end with it. Ferrets is stood in for by a plugin that takes the hook, as Runtimes is for profiles.
 */
const SHOP = '11111111-1111-4111-8111-111111111111';
const BLOG = '22222222-2222-4222-8222-222222222222';
const ref = (name: string): string => '${secret:' + name + '}';

const hosts: TestHost[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
});

const ferrets = (projects: FerretProjects) =>
  implementDaemon(
    definePlugin({
      id: 'ferrets',
      title: 'ferrets',
      version: '1.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: SecretScopes, key: 'ferrets' }] },
    }),
    { build: () => ({ hooks: { 'secrets.ferret-projects:ferrets': projects } }) },
  );

// A synthetic installed-program binding, as the limits composition tests use: only a store path is provable.
const PROVABLE = '/nix/store/0abc123def456ghi789jkl012mno345p-tool-1.0-bin/bin/tool';
const REPLACED = '/nix/store/9zzz123def456ghi789jkl012mno345p-other-2.0-bin/bin/other';
const bindProgram = async (path: string) =>
  path.startsWith('/nix/store/') ? ({ program: path, verify: async () => true } as never) : undefined;

async function world(projects?: FerretProjects) {
  const host = await testHost({
    plugins: [vault, ...(projects === undefined ? [] : [ferrets(projects)])],
    fakes: { asks: new StubAsksV2(), gate: new FakeGate() },
    bindProgram,
  });
  hosts.push(host);
  await host.runJob('inputs-restore');
  const api = host.provided(VaultPort);
  const owner = async (name: string, value: string, target?: object): Promise<void> => {
    const answer = await host.request('POST', '/v1/secrets', { body: { name, value, ...(target ? { target } : {}) } });
    expect(answer.status).toBe(200);
  };
  const env = async (ferret: string): Promise<string | undefined> => {
    const made = await api.childEnvironment(ferret as never, { KEY: ref('API_KEY') });
    if (!made.ok) return undefined;
    return host.provided(ChildEnvironmentPort).open(made.value as never)?.KEY;
  };
  return { host, api, owner, env };
}

// Sub-ferrets carry their lead's project on their own record (Ferrets stamps it at start, and answers the ROOT's), so the
// answer for them is the same project whatever folder they later move to.
const RECORDS: Record<string, string | undefined> = {
  lead: SHOP,
  helper: SHOP,
  'helper-moved': SHOP,
  other: BLOG,
  loose: undefined,
};
const projects: FerretProjects = { projectOf: async ferret => RECORDS[ferret] };

describe('a ferret resolves in its own scopes', () => {
  test('narrower wins: ferret, then the project Ferrets names, then the machine', async () => {
    const { owner, env } = await world(projects);
    await owner('API_KEY', 'machine-value-0001');
    await owner('API_KEY', 'shop-value-0002', { scope: 'project', id: SHOP });
    await owner('API_KEY', 'lead-value-0003', { scope: 'ferret', id: 'lead' });

    expect(await env('lead')).toBe('lead-value-0003');
    // A sub-ferret inherits its root lead's project, not the lead's own value.
    expect(await env('helper')).toBe('shop-value-0002');
    expect(await env('helper-moved')).toBe('shop-value-0002');
    // Another project's ferret and one outside any project reach the machine's only.
    expect(await env('other')).toBe('machine-value-0001');
    expect(await env('loose')).toBe('machine-value-0001');
    expect(await env('unknown-ferret')).toBe('machine-value-0001');
  });

  test('a project secret is invisible outside its project: with no machine value it is refused, not borrowed', async () => {
    const { owner, env } = await world(projects);
    await owner('API_KEY', 'shop-value-0002', { scope: 'project', id: SHOP });

    expect(await env('lead')).toBe('shop-value-0002');
    expect(await env('other')).toBeUndefined();
    expect(await env('loose')).toBeUndefined();
  });

  test('with no Ferrets to ask, or one that fails, every ferret reaches the machine only', async () => {
    for (const answer of [
      undefined,
      {
        projectOf: async (): Promise<string | undefined> => {
          throw new Error('unreadable');
        },
      },
    ]) {
      const { owner, env } = await world(answer);
      await owner('API_KEY', 'machine-value-0001');
      await owner('API_KEY', 'shop-value-0002', { scope: 'project', id: SHOP });
      expect(await env('lead')).toBe('machine-value-0001');
    }
  });

  test('plugin lists, the machine’s has() and the kernel’s resolver see the machine’s secrets only', async () => {
    const { host, api, owner } = await world(projects);
    await owner('API_KEY', 'machine-value-0001');
    await owner('SHOP_ONLY', 'shop-value-0002', { scope: 'project', id: SHOP });

    expect((await api.names()).map(secret => secret.name)).toEqual(['API_KEY']);
    expect(await api.has('SHOP_ONLY')).toBe(false);
    const resolver = host.provided(SecretResolverPort);
    expect(await resolver.resolve('API_KEY')).toBe('machine-value-0001');
    expect(await resolver.resolve('SHOP_ONLY')).toBeUndefined();
    expect(await resolver.resolve(`project:${SHOP}:SHOP_ONLY`)).toBeUndefined();
  });
});

describe('a ferret secret ends with the ferret for good, unless the owner keeps it', () => {
  const setup = async () => {
    const world_ = await world(projects);
    const { host, owner } = world_;
    await owner('API_KEY', 'machine-value-0001');
    await owner('API_KEY', 'shop-value-0002', { scope: 'project', id: SHOP });
    await owner('API_KEY', 'lead-value-0003', { scope: 'ferret', id: 'lead' });
    await owner('KEPT_KEY', 'kept-value-0004', { scope: 'ferret', id: 'lead' });
    const keep = await host.request('POST', '/v1/secrets/ferret:lead:KEPT_KEY/keep');
    expect(keep.status).toBe(200);
    const listed = async () =>
      (await host.request('GET', '/v1/secrets'))
        .json<{ secrets: { name: string; scope?: string; kept?: boolean }[] }>()
        .secrets.filter(secret => secret.scope === 'ferret')
        .map(secret => secret.name)
        .sort();
    const settle = async () => await new Promise(resolve => setTimeout(resolve, 50));
    return { ...world_, listed, settle };
  };

  test('stopping, resuming and a daemon restart keep it', async () => {
    const { host, env, listed, settle } = await setup();
    host.emit(FerretsChanged, { ferret: 'lead', generation: 1, state: 'stopped' });
    await settle();
    expect(await listed()).toEqual(['API_KEY', 'KEPT_KEY']);
    host.emit(FerretsChanged, { ferret: 'lead', generation: 2, state: 'working' });
    await settle();
    // A stop again (the daemon restarted: its memory of states is empty, and every ferret reports stopped first).
    host.emit(FerretsChanged, { ferret: 'lead', generation: 3, state: 'stopped' });
    await settle();
    expect(await listed()).toEqual(['API_KEY', 'KEPT_KEY']);
    expect(await env('lead')).toBe('lead-value-0003');
  });

  test('going away removes it once; Keep survives; the project and machine values stay', async () => {
    const { host, env, listed, settle } = await setup();
    host.emit(FerretsChanged, { ferret: 'lead', generation: 1, state: 'stopped', gone: true });
    await settle();
    expect(await listed()).toEqual(['KEPT_KEY']);
    expect(await env('lead')).toBe('shop-value-0002');
    const all = (await host.request('GET', '/v1/secrets')).json<{ secrets: { scope?: string; kept?: boolean }[] }>()
      .secrets;
    expect(all.find(secret => secret.kept === true)).toBeDefined();
    expect(all.some(secret => secret.scope === 'project')).toBe(true);
    expect(all.some(secret => secret.scope === undefined)).toBe(true);
  });
});

describe('a launch asks the resolved secret’s own program limit', () => {
  const HARNESS = '/usr/bin/claude';

  async function limited() {
    const made = await world(projects);
    await made.owner('API_KEY', 'machine-value-0001');
    await made.owner('API_KEY', 'shop-value-0002', { scope: 'project', id: SHOP });
    const set = await made.host.request('PUT', `/v1/secrets/project:${SHOP}:API_KEY/limits`, {
      body: { programs: ['curl'] },
    });
    expect(set.status).toBe(200);
    return made;
  }
  const launch = async (made: Awaited<ReturnType<typeof world>>, ferret: string, program?: string) =>
    await made.api.childEnvironment(ferret as never, { KEY: ref('API_KEY') }, false, program);

  test('a project secret limited to another program refuses the launch of a ferret in that project, naming the secret and the limit, never the value', async () => {
    const made = await limited();

    const refused = await launch(made, 'lead', HARNESS);

    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.error.code).toBe('secret_limited');
    expect(refused.error.sentence).toContain('API_KEY (project');
    expect(refused.error.sentence).toContain('program limit');
    expect(JSON.stringify(refused)).not.toContain('shop-value-0002');
  });

  test('a program that cannot be told fails closed on a program-limited secret', async () => {
    const made = await limited();

    expect((await launch(made, 'lead', '')).ok).toBe(false);
  });

  test('a ferret outside the project resolves the unlimited machine secret and launches; so does a launch that names no program', async () => {
    const made = await limited();

    const outside = await launch(made, 'other', HARNESS);
    const unchecked = await launch(made, 'lead');

    expect(outside.ok).toBe(true);
    expect(unchecked.ok).toBe(true);
    if (outside.ok)
      expect(made.host.provided(ChildEnvironmentPort).open(outside.value as never)?.KEY).toBe('machine-value-0001');
  });

  test('an unlimited secret launches with the program named', async () => {
    const made = await world(projects);
    await made.owner('API_KEY', 'shop-value-0002', { scope: 'project', id: SHOP });

    const launched = await launch(made, 'lead', HARNESS);

    expect(launched.ok).toBe(true);
  });
});

describe('the launch admission is asked again at the final start', () => {
  async function admitted(program: string, listed: string) {
    const made = await world(projects);
    await made.owner('API_KEY', 'shop-value-0002', { scope: 'project', id: SHOP });
    const set = await made.host.request('PUT', `/v1/secrets/project:${SHOP}:API_KEY/limits`, {
      body: { programs: [listed] },
    });
    expect(set.status).toBe(200);
    const handle = await made.api.childEnvironment('lead' as never, { KEY: ref('API_KEY') }, false, program);
    return { made, handle };
  }

  test('the program admitted is still admitted; another program is judged against the same limits, with the handle unspent', async () => {
    const { made, handle } = await admitted(PROVABLE, 'tool');

    expect(handle.ok).toBe(true);
    if (!handle.ok) return;
    expect(await made.api.stillAdmitted?.(handle.value, PROVABLE)).toBeUndefined();
    const other = await made.api.stillAdmitted?.(handle.value, REPLACED);
    expect(other).toContain('API_KEY (project');
    expect(other).toContain('program limit');
    expect(await made.api.stillAdmitted?.(handle.value, '')).toContain('program limit');
    // Asking again spends nothing: the handle still opens, once.
    expect(made.host.provided(ChildEnvironmentPort).open(handle.value as never)?.KEY).toBe('shop-value-0002');
  });

  test('a handle minted with no program admitted, and one this Vault never minted, ask nothing', async () => {
    const made = await world(projects);
    await made.owner('API_KEY', 'machine-value-0001');
    const none = await made.api.childEnvironment('lead' as never, { KEY: ref('API_KEY') });

    expect(none.ok && (await made.api.stillAdmitted?.(none.value, '/anything'))).toBeUndefined();
    expect(await made.api.stillAdmitted?.({} as never, '/anything')).toBeUndefined();
    expect(await made.api.stillAdmitted?.(null as never, '/anything')).toBeUndefined();
  });
});

describe('the kernel resolver’s limit check takes plain names only', () => {
  test('a stored key is refused before any limit is read; a plain name is asked as before', async () => {
    const { host, owner } = await world(projects);
    await owner('API_KEY', 'machine-value-0001');
    const resolver = host.provided(SecretResolverPort);

    expect(resolver.mayGoTo(`project:${SHOP}:API_KEY`, 'api.example')).toBe('a stored key is not a secret name');
    expect(resolver.mayGoTo('API_KEY', 'api.example')).toBeUndefined();
  });
});
