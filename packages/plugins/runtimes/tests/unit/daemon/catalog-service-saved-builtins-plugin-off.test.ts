/**
 * EVERY built-in a SAVED profile can name, with one harness's plugin OFF (E-276 PR 17b-2, review rounds 1 and 2).
 *
 * The built-ins are the layers `builtinProfileLayers` writes into a profile (`realisedEdits`, a pinned profile, an import):
 * `modelSets/ferretry-<harness>` (the starter model of the catalog its sign-in reads), `instructions/ferretry-work-alone`,
 * `settings/ferretry-claude-comfort`, and the base profile `profile/ferretry-<harness>` that holds all of them. A harness whose plugin is
 * off must keep every one of those NAMES known, so the fleet published from the files is what it was before the harness-kit move:
 * that harness published unavailable with the typed runtime-wide refusal, the other available, nothing unreadable.
 *
 * This goes through the REAL config adapter (`runtimesConfigFiles` and `readConfigAccountDocument`) and a recording provisioner; it
 * injects no starters, because the starters are what a missing kit used to take away.
 */
import { describe, expect, it } from 'bun:test';
import { fakeLoginChanges, fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { harnessKits, sourceHookFor } from '../../../daemon/adapters/profile-components.ts';
import { readConfigAccountDocument } from '../../../daemon/adapters/account-model-files.ts';
import { runtimesConfigFiles } from '../../../daemon/adapters/runtimes-config-files.ts';
import { runtimeKitRefusal } from '../../../daemon/lib/account/adapt.ts';
import type { HarnessKind } from '../../../daemon/lib/manifest.ts';
import type { FleetApplyPlan } from '../../../daemon/lib/provisioning.ts';
import { unavailableCatalogDeps } from '../../../daemon/lib/service/assembly.ts';
import { FleetCatalogService } from '../../../daemon/lib/service/catalog-service.ts';
import { REAL_KITS } from '../../support/real-kits.ts';

const NOW = 1_795_852_800_000;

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

const ENVIRONMENT = {
  variables: [],
  quotaSource: 'none',
  missingSecrets: [],
  test: { available: false, reason: 'probe' },
};

/** One catalog half whose default is `id`: the starter of the harness whose sign-in reads it. */
const half = (id: string) => ({
  models: [{ id, label: id, tier: 'best', context: 200000, efforts: ['low'], defaultEffort: 'low', default: true }],
});

/** What a saved configuration holds, by collection. */
type Config = Record<string, Record<string, unknown>>;

const claudeLayers = (...layers: string[]) => ({ contents: layers });

/** The saved profiles a person can have: each names a built-in layer, and each is the oldest layer or the only one. */
const CASES: Readonly<Record<string, Config>> = {
  'the starter model set and the comfort settings': {
    runtimes: {
      'saved-claude': { login: 'claude-env', profile: 'saved-claude' },
      'saved-codex': { login: 'codex-env', profile: 'saved-codex' },
    },
    profiles: {
      'saved-claude': claudeLayers(
        'modelSets/ferretry-claude',
        'instructions/ferretry-work-alone',
        'settings/ferretry-claude-comfort',
      ),
      'saved-codex': claudeLayers('modelSets/ferretry-codex', 'instructions/ferretry-work-alone'),
    },
  },
  'the built-in base profile': {
    runtimes: {
      'based-claude': { login: 'claude-env', profile: 'based-claude' },
      'based-codex': { login: 'codex-env', profile: 'based-codex' },
    },
    profiles: {
      'based-claude': claudeLayers('profile/ferretry-claude', 'instructions/ferretry-work-alone'),
      'based-codex': claudeLayers('profile/ferretry-codex'),
    },
  },
  'a pinned model set of their own': {
    runtimes: {
      'pinned-claude': { login: 'claude-env', profile: 'pinned-claude' },
      'pinned-codex': { login: 'codex-env', profile: 'pinned-codex' },
    },
    profiles: {
      'pinned-claude': claudeLayers(
        'modelSets/pinned-claude',
        'instructions/ferretry-work-alone',
        'settings/ferretry-claude-comfort',
      ),
      'pinned-codex': claudeLayers('modelSets/pinned-codex', 'instructions/ferretry-work-alone'),
    },
    'model-sets': {
      'pinned-claude': { models: ['claude-opus-5-5'], default: 'claude-opus-5-5' },
      'pinned-codex': { models: ['gpt-6'], default: 'gpt-6' },
    },
  },
  'nothing saved: the runtimes derived from the logins': {},
};

/** Publish the fleet of the saved `config` with only `on` plugins' kits, through the real config adapter. */
async function publish(config: Config, on: ReadonlySet<HarnessKind>) {
  const logins = fakeLogins([
    sampleLogin('claude-env', { store: 'environment', environment: ENVIRONMENT } as never),
    sampleLogin('codex-env', {
      harness: 'codex',
      harnesses: ['codex'],
      store: 'environment',
      environment: ENVIRONMENT,
    } as never),
    sampleLogin('claude-you'),
    sampleLogin('codex-you', { harness: 'codex', harnesses: ['codex'] }),
  ]);
  logins.setTemplates([
    { kind: 'templates', id: 'claude-env', harness: 'claude-code', env: { MARKER: 'claude' } },
    { kind: 'templates', id: 'codex-env', harness: 'codex', env: { MARKER: 'codex' } },
  ] as never);
  logins.setModelSources({
    catalogs: {
      anthropic: { label: 'Anthropic', docs: 'https://example.test/anthropic', claude: half('claude-opus-5-5') },
      openai: { label: 'OpenAI', docs: 'https://example.test/openai', codex: half('gpt-6') },
    },
    presets: [],
  } as never);
  const components = (hook: unknown) => {
    const kind = (['claude', 'codex'] as const).find(candidate => sourceHookFor('settings', candidate) === hook);
    const kit = kind === undefined || !on.has(kind) ? undefined : REAL_KITS.get(kind);
    return kit === undefined ? ('unavailable' as const) : { kit, list: async () => [], read: async () => undefined };
  };
  const kits = harnessKits(components as never);
  const files = runtimesConfigFiles({
    config: {
      collection: (definition: { collection: string }) => new Map(Object.entries(config[definition.collection] ?? {})),
      file: () => undefined,
    },
    components: components as never,
    within: <Answer>(work: Promise<Answer>) => work,
    pins: { read: async () => ({ state: 'read', pins: new Map() }), record: async () => {} },
    logins,
  } as never);
  const applied: FleetApplyPlan[] = [];
  let next = 0;
  const service = new FleetCatalogService({
    ...unavailableCatalogDeps(() => NOW, logins, fakeLoginChanges()),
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
    kits: () => kits,
    mint: () => `22000000-0000-4000-8000-${String(++next).padStart(12, '0')}`,
    provisioner: {
      apply: async (plan: FleetApplyPlan) => {
        applied.push(plan);
      },
    },
  } as never);
  const result = await service
    .publishFromFiles()
    .catch((error: { code?: string; message?: string }) => `${error.code ?? 'error'}: ${error.message ?? ''}`);
  const reading = await files.inEffect();
  return {
    result,
    unreadable: reading.unreadable,
    rows: (applied[0]?.manifest.accounts ?? []).map(({ kind, available, unavailableReason }) => ({
      kind,
      available,
      unavailableReason,
    })),
    refusal: (kind: HarnessKind) => runtimeKitRefusal(kind, kits.get(kind)),
  };
}

const KINDS: readonly HarnessKind[] = ['claude', 'codex'];

describe('a saved profile that names a built-in layer, with one harness’s plugin off', () => {
  for (const [name, config] of Object.entries(CASES))
    describe(name, () => {
      it('should publish both harnesses when both plugins are on', async () => {
        const both = await publish(config, new Set(KINDS));

        expect(both.result).toBe('applied');
        expect(both.unreadable).toEqual([]);
        expect(both.rows.every(row => row.available)).toBe(true);
        expect(new Set(both.rows.map(row => row.kind))).toEqual(new Set(KINDS));
      });

      for (const off of KINDS) {
        const other = KINDS.find(kind => kind !== off) as HarnessKind;
        it(`should publish ${off} unsupported by name and ${other} available when the ${off} plugin is off`, async () => {
          const published = await publish(config, new Set([other]));

          expect(published.result).toBe('applied');
          expect(published.unreadable).toEqual([]);
          expect(published.refusal(off)).toEqual({
            kind: 'harness-unsupported',
            message: `${off === 'claude' ? 'claude-code' : 'codex'} is not supported here`,
          });
          expect(new Set(published.rows.map(row => row.kind))).toEqual(new Set(KINDS));
          for (const row of published.rows)
            expect([row.kind, row.available, row.unavailableReason]).toEqual(
              row.kind === off
                ? [off, false, `${off === 'claude' ? 'claude-code' : 'codex'} is not supported here`]
                : [other, true, null],
            );
        });
      }
    });
});
