/**
 * What a launch selects its layers from: the runtimes and profiles IN EFFECT (`FleetCatalogService.effectiveStacks`), the
 * account model `runtime show` reads, through the REAL config adapter. It holds what a roster shows for a login-derived
 * runtime (its pin, its generated profile) and that reading it asks Logins for nothing: no list, so no credential status.
 */
import { describe, expect, it } from 'bun:test';
import { fakeLoginChanges, fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { harnessKits } from '../../../daemon/adapters/profile-components.ts';
import { readConfigAccountDocument } from '../../../daemon/adapters/account-model-files.ts';
import { runtimesConfigFiles } from '../../../daemon/adapters/runtimes-config-files.ts';
import { unavailableCatalogDeps } from '../../../daemon/lib/service/assembly.ts';
import { FleetCatalogService } from '../../../daemon/lib/service/catalog-service.ts';
import { effectiveStacksSource } from '../../../daemon/lib/service/effective-stacks.ts';
import { memoryPins, modelSourcesOf } from '../../support/starters.ts';
import { KIT_OWNERS } from '../../support/real-kits.ts';

const LAYOUT = {
  stateHome: '/review',
  userHome: '/review/person',
  fleetDirectory: '/review/fleet',
  binDirectory: '/review/fleet/bin',
  homesDirectory: '/review/fleet/homes',
  assetsDirectory: '/review/fleet/assets',
  manifestPath: '/review/fleet/manifest.json',
  defaultHomeDirectories: ['/review/person/.claude', '/review/person/.codex'],
} as const;

const PINNED = 'ferretry-claude-pinned-claude-sonnet-5-5';

/** The service over the real adapter, a host login `claude-you` pinned to Sonnet while Opus is the starter, and a spy on the login list. */
function world(profiles: Record<string, unknown> = {}) {
  const logins = fakeLogins([sampleLogin('claude-you')]);
  logins.setModelSources(modelSourcesOf({ claude: 'claude-opus-5-5', codex: 'gpt-6' }));
  const listed = { count: 0 };
  const list = logins.list.bind(logins);
  (logins as { list: typeof logins.list }).list = async () => {
    listed.count += 1;
    return await list();
  };
  const files = runtimesConfigFiles({
    config: {
      collection: (definition: { collection: string }) =>
        new Map(Object.entries(({ profiles } as Record<string, Record<string, unknown>>)[definition.collection] ?? {})),
      file: () => undefined,
    },
    components: KIT_OWNERS,
    within: <Answer>(work: Promise<Answer>) => work,
    pins: memoryPins({ 'claude:claude-you': 'claude-sonnet-5-5' }),
    logins,
  } as never);
  const service = new FleetCatalogService({
    ...unavailableCatalogDeps(() => 1_795_852_800_000, logins, fakeLoginChanges()),
    document: (fresh: Parameters<typeof readConfigAccountDocument>[2]) =>
      readConfigAccountDocument(files, { configDirectory: '/review/config' }, fresh),
    readAsset: async () => undefined,
    ids: async () => undefined,
    locate: () => '/review/tool',
    commandExists: () => true,
    documentRevision: async () => 'absent',
    claudeStatusline: () => "'fy' statusline",
    fyCommand: 'fy',
    credentials: logins,
    layout: LAYOUT,
    hostCodexHome: '/review/person/.codex',
    kits: () => harnessKits(KIT_OWNERS),
    mint: () => '22000000-0000-4000-8000-000000000001',
    provisioner: { apply: async () => {} },
  } as never);
  return { service, listed };
}

describe('the runtimes and profiles in effect, for a launch', () => {
  it('names the generated pinned profile a login-derived runtime runs on, with its built-in layers', async () => {
    // Arrange
    const { service } = world();

    // Act
    const stacks = await service.effectiveStacks(true);

    // Assert
    expect(stacks.profileOf('claude-you')).toBe(PINNED);
    expect(stacks.layersOf(PINNED)).toContain('instructions/ferretry-work-alone');
    expect(stacks.layersOf(PINNED)?.some(layer => layer.startsWith('skills/'))).toBe(false);
  });

  it('reads an explicit profile of the same name as the generated one, as the roster does', async () => {
    // Arrange
    const { service } = world({ [PINNED]: { contents: ['instructions/ferretry-work-alone'] } });

    // Act
    const stacks = await service.effectiveStacks(true);

    // Assert
    expect(stacks.layersOf(PINNED)).toEqual(['instructions/ferretry-work-alone']);
  });

  it('lists no login, so reads no credential status, once a load has been made', async () => {
    // Arrange — the load a start makes.
    const { service, listed } = world();
    await service.effectiveStacks(true);
    const before = listed.count;

    // Act — what an existing ferret's relaunch-settings check reads.
    await service.effectiveStacks(false);
    await service.effectiveStacks(false);

    // Assert
    expect(listed.count - before).toBe(0);
  });
});

describe('the reader a launch asks', () => {
  const modelStacks = { profileOf: () => 'from-model', layersOf: () => ['skills/from-model'] };
  const files = (harness?: string) => ({
    runtimes: () =>
      new Map([['file', { login: 'l', profile: 'from-file', ...(harness === undefined ? {} : { harness }) }]]) as never,
    profiles: () => new Map([['from-file', { contents: ['skills/from-file'] }]]) as never,
  });

  it('reads a runtime the account model holds from the model', async () => {
    const read = effectiveStacksSource({ ...files('claude-code'), model: async () => modelStacks });
    expect((await read('file', false)).profileOf('file')).toBe('from-model');
  });

  it('reads a native runtime (a harness the model cannot hold) from its file, never asking the model', async () => {
    const read = effectiveStacksSource({
      ...files('opencode'),
      model: async () => {
        throw new Error('the model must not be read');
      },
    });
    const stacks = await read('file', false);
    expect([stacks.profileOf('file'), stacks.layersOf('from-file')]).toEqual(['from-file', ['skills/from-file']]);
  });

  it('reads the files on a daemon that holds no model, and refuses (never answers empty) when the model cannot be read', async () => {
    const none = effectiveStacksSource({ ...files(), model: async () => undefined });
    expect((await none('file', false)).profileOf('file')).toBe('from-file');
    const broken = effectiveStacksSource({
      ...files(),
      model: async () => {
        throw new Error('cannot read');
      },
    });
    await expect(broken('file', false)).rejects.toThrow('cannot read');
  });
});
