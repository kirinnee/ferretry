/**
 * `FleetCatalogService` paths the pipeline and login suites do not drive: the reads over real component files, the
 * republish, the executors, the runtime facts a removal reads and the ways an apply ends.
 *
 * The service is built over fakes of its ports (the document, the assets, the provisioner), so every assertion is on
 * what the service returns, throws or hands to a port.
 */
import { describe, it } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import { fakeLoginChanges, fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import should from 'should';
import { readChangeRecovery } from '../../../app/features/fleet/shell/apply-change.ts';
import type { RuntimesClient } from '../../../app/lib/client.ts';
import type { AccountChange } from '../../../contract/index.ts';
import { parseAccountModel } from '../../../daemon/lib/account/schema.ts';
import { RuntimeIdsMovedAsideError, type RuntimeIds } from '../../../daemon/lib/account/ids.ts';
import { unavailableCatalogDeps } from '../../../daemon/lib/service/assembly.ts';
import {
  FleetCatalogRefusal,
  FleetCatalogService,
  type FleetCatalogServiceDeps,
} from '../../../daemon/lib/service/catalog-service.ts';
import { FleetApplyFailureError, type FleetApplyCommittedState } from '../../../daemon/lib/provisioning.ts';
import type { RuntimeSessionRecord } from '../../../daemon/lib/service/runtime-sessions.ts';
import { REAL_KITS } from '../../support/real-kits.ts';

const NOW = 1_794_052_800_000;

const DOCUMENT = {
  version: 1,
  credentials: {
    'claude-you': { harness: 'claude', store: 'host', disabled: { reason: 'away', until: '2030-01-01' } },
    'claude-two': { harness: 'claude', store: 'ferretry' },
  },
  components: {
    instructions: { notes: { file: 'components/instructions/notes.md' }, absent: { file: 'components/missing.md' } },
    mcp: { srv: { command: 'srv-bin', args: ['--x'] } },
    skills: { sk: { items: ['sk'] }, none: { items: ['ghost'] } },
    settings: {
      'cl-settings': { harness: 'claude', file: 'components/settings/cl-settings.json' },
      'bad-settings': { harness: 'claude', file: 'components/settings/bad-settings.json' },
      'cx-settings': { harness: 'codex', file: 'components/settings/cx-settings.toml' },
      'env-only': { harness: 'claude', env: { KEPT: 'yes' } },
    },
    hooks: {
      'cl-hooks': { harness: 'claude', file: 'components/hooks/cl-hooks.json' },
      'bad-hooks': { harness: 'claude', file: 'components/hooks/bad-hooks.json' },
      'dir-hooks': { harness: 'claude', directory: 'components/hooks/dir-hooks' },
    },
  },
  profiles: {
    default: {
      layers: [
        'instructions/notes',
        'mcp/srv',
        'skills/sk',
        'settings/cl-settings',
        'settings/env-only',
        'hooks/cl-hooks',
        'hooks/dir-hooks',
      ],
    },
  },
  runtimes: {
    'claude-default': { credential: 'claude-you', profile: 'default' },
    second: {
      credential: 'claude-two',
      profile: 'default',
      disabled: { reason: 'later', until: '2029-01-01' },
    },
  },
} as const;

const MODEL = parseAccountModel(DOCUMENT);

const ASSETS: Readonly<Record<string, string>> = {
  'components/instructions/notes.md': '# notes',
  'components/settings/cl-settings.json': '{"theme":"dark"}',
  'components/settings/bad-settings.json': '{ not json',
  'components/settings/cx-settings.toml': 'model = "x"',
  'components/hooks/cl-hooks.json': '{"hooks":{}}',
  'components/hooks/bad-hooks.json': '{ not json',
};

const LAYOUT = {
  stateHome: '/fy',
  userHome: '/home/person',
  fleetDirectory: '/fy/fleet',
  binDirectory: '/fy/fleet/bin',
  homesDirectory: '/fy/fleet/homes',
  assetsDirectory: '/fy/fleet/assets',
  manifestPath: '/fy/fleet/manifest.json',
  defaultHomeDirectories: ['/home/person/.claude', '/home/person/.codex'],
} as const;

const OWNER = { governed: false, decide: () => ({ allowed: true, refusal: 'granted' as const }) };

const MANIFEST_SHAPE = { version: 1, generatedAt: '2027-01-15T08:00:00.000Z', accounts: [], runtimes: [] } as const;

const COMMITTED: FleetApplyCommittedState = {
  accountCount: 1,
  operationCount: 2,
  manifestPath: '/fy/fleet/manifest.json',
  manifest: MANIFEST_SHAPE,
  prunedWrappers: [],
  sharedHistory: [],
};

interface Options {
  readonly format?: 'none' | 'present';
  readonly apply?: NonNullable<FleetCatalogServiceDeps['provisioner']['apply']>;
  readonly preview?: FleetCatalogServiceDeps['provisioner']['preview'];
  readonly overrides?: Partial<FleetCatalogServiceDeps>;
}

function world(options: Options = {}) {
  const applied: { operations: number }[] = [];
  const logins = fakeLogins([sampleLogin('claude-you')]);
  const changes = fakeLoginChanges();
  const base = unavailableCatalogDeps(() => NOW, logins, changes);
  const deps: FleetCatalogServiceDeps = {
    ...base,
    document: async () => ({
      format: options.format ?? 'present',
      model: MODEL,
      revision: 'rev-1',
      unreadable: [],
      stoodInLogins: [],
      documents: () => [
        { path: '/fy/config/runtimes/claude-default.yaml', content: '# moved\n', mode: 0o600, expect: 'absent' },
      ],
    }),
    readAsset: async path => ASSETS[path.replace('/fy/fleet/assets/', '')],
    documentRevision: async () => 'absent',
    ids: async () => undefined,
    locate: () => '/usr/bin/claude',
    credentials: logins,
    loginChanges: changes,
    configWriter: { write: async () => undefined },
    layout: LAYOUT,
    claudeStatusline: () => "'fy' statusline",
    fyCommand: '/opt/ferretry/bin/fy',
    kits: () => REAL_KITS,
    provisioner: {
      preview: options.preview ?? (async plan => ({ ...plan, sharedHistory: [] })),
      apply:
        options.apply ??
        (async plan => {
          applied.push({ operations: plan.operations.length });
          return {
            accountCount: plan.manifest.accounts.length,
            operationCount: plan.operations.length,
            manifestPath: '/fy/fleet/manifest.json',
            prunedWrappers: [],
            sharedHistory: [],
          };
        }),
    },
    ...options.overrides,
  };
  return { service: new FleetCatalogService(deps), deps, applied, logins, changes };
}

const rejection = async (work: Promise<unknown>): Promise<unknown> =>
  await work.then(
    () => undefined,
    (error: unknown) => error,
  );

const RENAME: AccountChange = { kind: 'runtime.rename', name: 'second', to: 'renamed' };
const REMOVE: AccountChange = { kind: 'runtime.remove', name: 'second' };

describe('the reads, over a machine whose components are real files', () => {
  it('should say what this caller may do to the machine, and refuse by default when it cannot tell who is asking', async () => {
    const { service } = world();
    const unknown = await service.machine(undefined);
    should(unknown.authority).eql({ mayApply: false, applyRefusal: 'undetermined' });
    const owner = await service.machine(OWNER);
    should(owner.authority).eql({ mayApply: true, applyRefusal: 'granted' });
    const stepUp = await service.machine({
      governed: true,
      decide: () => ({ allowed: false, refusal: 'step-up-required' as const }),
    });
    should(stepUp.authority).eql({ mayApply: false, applyRefusal: 'step-up-required' });
  });

  it('should list the components, the profiles and the runtimes from the files in effect', async () => {
    const { service } = world();
    const components = await service.components();
    should(components.kinds.map(group => group.kind))
      .containEql('instructions')
      .and.containEql('settings');
    const profiles = await service.profiles();
    should(profiles.profiles.map(profile => profile.name)).eql(['default']);
    const runtimes = await service.runtimes();
    should(runtimes.runtimes.map(runtime => runtime.name).toSorted()).eql(['claude-default', 'second']);
  });

  it('should read a component that is not a file at all as missing, and an unparseable one as nothing', async () => {
    const reads: string[] = [];
    const { service } = world({
      overrides: {
        readAsset: async path => {
          reads.push(path);
          return ASSETS[path.replace('/fy/fleet/assets/', '')];
        },
      },
    });
    await service.components();
    should(reads).containEql('/fy/fleet/assets/components/settings/bad-settings.json');
    should(reads).containEql('/fy/fleet/assets/components/hooks/bad-hooks.json');
    should(reads.some(path => path.endsWith('SKILL.md'))).be.true();
  });

  it('should report the earliest moment a switched-off login or runtime comes back on', async () => {
    const { service } = world();
    should(await service.nextDisableExpiry()).equal(Date.parse('2029-01-01'));
  });

  it('should show a status word for no login when the credentials list fails', async () => {
    const { service } = world({
      overrides: {
        credentials: {
          list: async () => {
            throw new Error('logins are away');
          },
        },
      },
    });
    const runtimes = await service.runtimes();
    should(runtimes.runtimes).have.length(2);
  });

  it('should refuse a read in a sentence when the configuration cannot be read', async () => {
    const { service } = world({
      overrides: {
        document: async () => {
          throw new Error('disk gone');
        },
      },
    });
    const failure = await rejection(service.components());
    should(failure).be.instanceOf(FleetCatalogRefusal);
    should((failure as FleetCatalogRefusal).code).equal('fleet_catalog_unreadable');
    should((failure as FleetCatalogRefusal).message).containEql('disk gone');
  });

  it('should show a profile draft resolved over the files in effect, writing nothing', async () => {
    const { service, applied } = world();
    const draft = await service.previewProfile({ layers: ['instructions/notes'], editing: 'default' });
    should(draft.harnesses.map(entry => entry.harness)).eql(['claude-code', 'codex']);
    should(draft.refusal).be.undefined();
    should(applied).have.length(0);
  });
});

describe('republishing the configuration as it already is', () => {
  const sources = async () => ({ catalogs: {}, presets: [] });
  const fixed = () => {
    let count = 0;
    return () => {
      count += 1;
      return `00000000-0000-4000-8000-${String(count).padStart(12, '0')}`;
    };
  };

  it('should have nothing to do on a machine with no configuration, or one wired without catalogs', async () => {
    should(await world({ format: 'none', overrides: { modelCatalogs: sources } }).service.republish()).equal('skipped');
    should(await world().service.republish()).equal('skipped');
  });

  it('should rebuild an unreadable manifest on a machine wired without catalogs when asked to, and only then', async () => {
    const asked = world();
    should(await asked.service.republish({ rebuild: true })).equal('applied');
    should(asked.applied).have.length(1);
    should(await world().service.republish({})).equal('skipped');
    should(await world({ format: 'none' }).service.republish({ rebuild: true })).equal('skipped');
  });

  it('should publish when nothing is published yet, and leave a manifest that already says the same', async () => {
    const plans: { manifest: { generatedAt: string } }[] = [];
    const first = world({
      overrides: { modelCatalogs: sources, mint: fixed() },
      apply: async plan => {
        plans.push(plan);
        return { accountCount: 1, operationCount: 1, manifestPath: '/m', prunedWrappers: [], sharedHistory: [] };
      },
    });
    should(await first.service.republish()).equal('applied');
    const published = { ...plans[0]?.manifest, generatedAt: 'an earlier time' };

    const same = world({
      overrides: { modelCatalogs: sources, mint: fixed(), publishedManifest: async () => published },
    });
    should(await same.service.republish()).equal('unchanged');
    should(same.applied).have.length(0);

    const moved = world({
      overrides: {
        modelCatalogs: sources,
        mint: fixed(),
        publishedManifest: async () => published,
        wrappersCurrent: async () => false,
      },
    });
    should(await moved.service.republish()).equal('applied');

    const different = world({
      overrides: {
        modelCatalogs: sources,
        mint: fixed(),
        publishedManifest: async () => ({ ...published, version: 99 }),
      },
    });
    should(await different.service.republish()).equal('applied');

    for (const unreadable of [null, 'text', undefined]) {
      const other = world({
        overrides: { modelCatalogs: sources, mint: fixed(), publishedManifest: async () => unreadable },
      });
      should(await other.service.republish()).equal('applied');
    }
  });

  it('should refuse in a sentence when the plan cannot be made, and when the publish fails', async () => {
    const unplannable = world({
      overrides: {
        modelCatalogs: sources,
        ids: async () => {
          throw new Error('ids are unreadable');
        },
      },
    });
    const planned = await rejection(unplannable.service.republish());
    should(planned).match({ code: 'fleet_change_refused', message: 'ids are unreadable' });

    const failing = world({
      overrides: { modelCatalogs: sources, mint: fixed() },
      apply: async () => {
        throw new Error('the disk is full');
      },
    });
    const published = await rejection(failing.service.republish());
    should(published).match({ code: 'fleet_change_failed', message: 'the disk is full' });
  });
});

describe('staging a change', () => {
  it('should read a staged change back, without the text a component carries', async () => {
    const { service } = world();
    const staged = await service.propose({
      kind: 'component.put',
      name: 'fresh',
      create: true,
      component: { kind: 'instructions' },
      content: '# secret-looking text',
    });
    should(staged.change).not.have.property('content');
    should(staged.preview).match({ kind: 'apply' });
    const again = await service.read(staged.id);
    should(again.id).equal(staged.id);
    should(again.change).not.have.property('content');
    // The text lives in Runtimes' own config item, written by the config writer: no document lands in the asset tree.
    should(
      (again.preview as unknown as { documents: { path: string }[] }).documents.map(file => file.path),
    ).not.containEql('/fy/fleet/assets/components/instructions/fresh.md');
  });

  it('should let the newest dry run of one delete stand for the older one, and leave every other change waiting', async () => {
    const spare = { layers: ['instructions/notes'] };
    const model = parseAccountModel({ ...DOCUMENT, profiles: { ...DOCUMENT.profiles, spare, other: spare } });
    const { service } = world({
      overrides: {
        document: async () => ({
          format: 'present' as const,
          model,
          revision: 'rev-1',
          unreadable: [],
          stoodInLogins: [],
          documents: () => [],
        }),
      },
    });
    const other = await service.propose({ kind: 'profile.remove', name: 'other' });
    const older = await service.propose({ kind: 'profile.remove', name: 'spare' });

    const newer = await service.propose({ kind: 'profile.remove', name: 'spare' });

    should((await service.read(newer.id)).id).equal(newer.id);
    should((await service.read(other.id)).id).equal(other.id);
    should(await rejection(service.read(older.id))).match({ message: /no open fleet proposal/u });
  });

  it('should name the runtimes an edit to a used component lands on, even though no row reads differently', async () => {
    const { service } = world();
    const staged = await service.propose({
      kind: 'component.put',
      name: 'notes',
      create: false,
      component: { kind: 'instructions' },
      content: '# new notes',
    });
    const names = (staged.preview as unknown as { runtimes: { name: string }[] }).runtimes.map(runtime => runtime.name);
    should(names.toSorted()).eql(['claude-default', 'second']);
  });

  it('should answer a read of a change nobody staged', async () => {
    const { service } = world();
    const failure = await rejection(service.read('nothing'));
    should(failure).match({ code: 'fleet_change_unknown' });
  });

  it('should let an error that is not a proposal refusal through as it is', async () => {
    const { service } = world({
      overrides: {
        mintId: () => {
          throw new Error('no entropy');
        },
      },
    });
    const failure = await rejection(service.propose(REMOVE));
    should(failure).be.instanceOf(Error);
    should(failure).not.be.instanceOf(FleetCatalogRefusal);
    should((failure as Error).message).equal('no entropy');
  });

  it('should refuse in a sentence when the runtime ids cannot be read', async () => {
    const { service } = world({
      overrides: {
        ids: async () => {
          throw new Error('ids are unreadable');
        },
      },
    });
    const failure = await rejection(service.propose(REMOVE));
    should(failure).match({
      code: 'fleet_change_refused',
      message: 'the runtime ids could not be read: ids are unreadable',
    });
  });

  it('should keep every read answering and every planner refusing while an interrupted apply left ids.json moved aside', async () => {
    const movedAside = `ids.json is missing; an original sits beside it (mv .fy-fleet-backup-x ids.json)`;
    const { service } = world({
      overrides: {
        modelCatalogs: async () => ({ catalogs: {}, presets: [] }),
        ids: async () => {
          throw new RuntimeIdsMovedAsideError(movedAside);
        },
      },
    });

    // The reads show what they showed before (no ids), they never answer a 500.
    should((await service.runtimes()).runtimes.every(runtime => typeof runtime.name === 'string')).be.true();
    should(await service.currentRuntimeName('former-second')).be.undefined();
    // The planners refuse, in the sentence that names the original and the command.
    should(await rejection(service.propose(REMOVE))).match({
      code: 'fleet_change_refused',
      message: new RegExp(`the runtime ids could not be read: .*${movedAside.replaceAll(/[()]/gu, '\\$&')}`, 'u'),
    });
    should(await rejection(service.republish())).match({ code: 'fleet_change_refused', message: movedAside });
  });

  it('should let a failure that is not a refusal of the change through', async () => {
    const { service } = world({
      overrides: {
        readAsset: async () => {
          throw new Error('the asset tree fell over');
        },
      },
    });
    const failure = await rejection(
      service.propose({ kind: 'profile.put', name: 'other', layers: ['settings/cl-settings'], create: true }),
    );
    should(failure).not.be.instanceOf(FleetCatalogRefusal);
    should((failure as Error).message).equal('the asset tree fell over');
  });

  it('should refuse a change it cannot plan or preview, in a sentence', async () => {
    const { service } = world({
      preview: async () => {
        throw new Error('the preview fell over');
      },
    });
    const failure = await rejection(service.propose(REMOVE));
    should(failure).match({ code: 'fleet_change_refused', message: 'the preview fell over' });
  });

  it('should let a thing that is not an error through as it is', async () => {
    const { service } = world({
      preview: async () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw 'not an error';
      },
    });
    should(await rejection(service.propose(REMOVE))).equal('not an error');
  });
});

describe('the sessions a runtime change reaches', () => {
  const record = (
    id: string,
    agent: string,
    status: RuntimeSessionRecord['status'] = 'running',
  ): RuntimeSessionRecord => ({
    id,
    name: `ferret-${id}`,
    harness: 'claude',
    agent,
    status,
  });
  const ids: RuntimeIds = {
    runtimes: {
      second: { id: 'id-second', formerNames: ['former-second'] },
      other: { id: 'id-other', formerNames: [] },
    },
  } as unknown as RuntimeIds;

  it('should count the ferrets running on a runtime by any spelling, and leave out the ones that ended', async () => {
    const { service } = world({
      overrides: {
        ids: async () => ids,
        sessionRecords: async () => [
          record('1', 'second'),
          record('2', 'former-second'),
          record('3', 'id-second'),
          record('4', 'second', 'completed'),
          record('5', 'claude-default'),
        ],
      },
    });
    const staged = await service.propose(REMOVE);
    const running = (staged.preview as unknown as { runningSessions?: { id: string }[] }).runningSessions;
    should(running?.map(session => session.id)).eql(['1', '2', '3']);
    should(staged.consequences.join(' ')).match(/3 ferrets are running on it/u);
  });

  it('should name the runtime a former name now answers to, and nothing else', async () => {
    const { service } = world({ overrides: { ids: async () => ids } });

    should(await service.currentRuntimeName('former-second')).equal('second');
    should(await service.currentRuntimeName('second')).be.undefined();
    should(await service.currentRuntimeName('id-second')).be.undefined();
    should(await service.currentRuntimeName('nobody')).be.undefined();
  });

  it('should have no former name to resolve on a machine with no ids.json, and refuse when it cannot be read', async () => {
    should(await world().service.currentRuntimeName('former-second')).be.undefined();
    const unreadable = world({
      overrides: {
        ids: async () => {
          throw new Error('ids.json could not be read');
        },
      },
    });
    await should(unreadable.service.currentRuntimeName('former-second')).be.rejectedWith(
      /ids\.json could not be read/u,
    );
  });

  it('should say only what it knows when the session records cannot be read, or none run on it', async () => {
    const unreadable = world({
      overrides: {
        ids: async () => ids,
        sessionRecords: async () => {
          throw new Error('no records');
        },
      },
    });
    const staged = await unreadable.service.propose(REMOVE);
    should(staged.preview).not.have.property('runningSessions');

    const none = world({ overrides: { ids: async () => ids, sessionRecords: async () => [] } });
    should((await none.service.propose(REMOVE)).preview).not.have.property('runningSessions');

    const unnamed = world({ overrides: { sessionRecords: async () => [record('1', 'second')] } });
    const bare = await unnamed.service.propose(REMOVE);
    should((bare.preview as unknown as { runningSessions?: unknown[] }).runningSessions).have.length(1);
  });

  it('should re-point the session records once a rename has landed, and never fail the rename over it', async () => {
    const renamed: unknown[] = [];
    const ok = world({
      overrides: {
        renameSessions: async rename => {
          renamed.push(rename);
          return 1;
        },
      },
    });
    const staged = await ok.service.propose(RENAME);
    should(await ok.service.apply(staged.id, OWNER)).match({ outcome: 'applied', apply: { outcome: 'committed' } });
    should(renamed).eql([
      { from: 'second', to: 'renamed', fromWrapper: '/fy/fleet/bin/second', toWrapper: '/fy/fleet/bin/renamed' },
    ]);

    const failing = world({
      overrides: {
        renameSessions: async () => {
          throw new Error('records are locked');
        },
      },
    });
    const again = await failing.service.propose(RENAME);
    should(await failing.service.apply(again.id, OWNER)).match({ outcome: 'applied', apply: { outcome: 'committed' } });
  });
});

describe('a settings component whose text is saved with the change', () => {
  it('should write the saved file with the model, against the revision it was read at', async () => {
    const written: { path: string; content: string; expect: string }[] = [];
    const { service } = world({
      overrides: {
        documentRevision: async path => `rev:${path}`,
        configWriter: {
          write: async documents => {
            for (const document of documents) written.push(document as never);
          },
        },
      },
    });

    const staged = await service.propose({
      kind: 'component.put',
      name: 'fresh',
      component: { kind: 'settings', harness: 'claude-code' },
      content: '{"permissions":{}}\n',
      create: true,
    });
    await service.apply(staged.id, OWNER);

    const file = written.find(document => document.content === '{"permissions":{}}\n');
    should(file?.path).containEql('settings');
    should(file?.expect).equal(`rev:${file?.path}`);
  });
});

describe('what a change asks the person to confirm', () => {
  const asked = async (paths: readonly string[]) => {
    const first = world();
    const { service } = world({
      overrides: {
        document: async () => ({
          ...(await first.deps.document()),
          documents: () => paths.map(path => ({ path: `/fy/config/${path}`, content: 'text: words\n', mode: 0o600 })),
        }),
      },
    });
    const staged = await service.propose(REMOVE);
    const opened: unknown[] = [];
    await service.apply(staged.id, OWNER, undefined, {
      open: (kind, needsOwnConfirmation) => {
        opened.push([kind, needsOwnConfirmation]);
        return undefined;
      },
    });
    return opened;
  };

  it('should ask when any file it writes is an instructions item, which would otherwise be held and not written at all', async () => {
    should(await asked(['instructions/my-words.yaml'])).deepEqual([[REMOVE.kind, true]]);
    should(await asked(['profiles/Default.yaml', 'instructions/my-words.yaml'])).deepEqual([[REMOVE.kind, true]]);
  });

  it('should ask nothing for a documents-only change that takes no runtime off its login', async () => {
    // A profile edit writes files but moves no runtime: no question (the runtime rules are in the table below).
    const first = world();
    const { service } = world({
      overrides: {
        document: async () => ({
          ...(await first.deps.document()),
          documents: () => [{ path: '/fy/config/model-sets/my-models.yaml', content: 'text: words\n', mode: 0o600 }],
        }),
      },
    });
    const staged = await service.propose({ kind: 'runtime.channel', name: 'second', channel: 'typed' });
    const opened: unknown[] = [];
    await service.apply(staged.id, OWNER, undefined, {
      open: (kind, needsOwnConfirmation) => {
        opened.push([kind, needsOwnConfirmation]);
        return undefined;
      },
    });
    should(opened).deepEqual([['runtime.channel', false]]);
  });

  it('should compare a change with the files BEFORE the passkey is asked for: a stale change opens no act', async () => {
    let revision = 'rev-1';
    const first = world();
    const { service } = world({
      overrides: { document: async () => ({ ...(await first.deps.document()), revision }) },
    });
    const staged = await service.propose({
      kind: 'runtime.put',
      name: 'claude-default',
      credential: 'claude-two',
      profile: 'default',
      create: false,
      addAnother: true,
    });
    revision = 'rev-2';
    const opened: unknown[] = [];
    const error = await rejection(
      service.apply(staged.id, OWNER, undefined, {
        open: (kind, needsOwnConfirmation) => {
          opened.push([kind, needsOwnConfirmation]);
          return undefined;
        },
      }),
    );
    should(String((error as Error).message)).containEql('changed on this machine');
    should(opened).deepEqual([]);
  });

  // lizzette's table: EVERY change of a runtime, on what the page is told to ask for. Asking = one passkey, bound to this change.
  const TABLE: readonly (readonly [string, AccountChange, boolean])[] = [
    ['remove', { kind: 'runtime.remove', name: 'second' }, true],
    [
      'another login',
      {
        kind: 'runtime.put',
        name: 'claude-default',
        credential: 'claude-two',
        profile: 'default',
        create: false,
        addAnother: true,
      },
      true,
    ],
    [
      'the same login and profile saved again (nothing moves)',
      { kind: 'runtime.put', name: 'claude-default', credential: 'claude-you', profile: 'default', create: false },
      false,
    ],
    // It writes the new file and removes the old one, and the config layer holds that removal: unasked, a paired device got a 409.
    ['rename', { kind: 'runtime.rename', name: 'second', to: 'third' }, true],
    ['off', { kind: 'runtime.disable', name: 'claude-default' }, false],
    ['on', { kind: 'runtime.enable', name: 'second' }, false],
    ['replies channel', { kind: 'runtime.channel', name: 'second', channel: 'typed' }, false],
  ];

  for (const [word, change, asks] of TABLE)
    it(`runtime change "${word}": ${asks ? 'asks for the one passkey first' : 'asks nothing, it must just work'}`, async () => {
      const { service } = world();
      const staged = await service.propose(change);
      const opened: unknown[] = [];
      await service.apply(staged.id, OWNER, undefined, {
        open: (kind, needsOwnConfirmation) => {
          opened.push([kind, needsOwnConfirmation]);
          return undefined;
        },
      });
      should(opened).deepEqual([[change.kind, asks]]);
    });
});

describe('how an apply ends', () => {
  it('should report a rolled-back apply as an outcome rather than a throw', async () => {
    const { service } = world({
      apply: async () => {
        throw new FleetApplyFailureError({ kind: 'rolled-back', failedOperation: 'file /x', reason: 'disk is full' });
      },
    });
    const staged = await service.propose(REMOVE);
    should(await service.apply(staged.id, OWNER)).match({
      outcome: 'applied',
      apply: { outcome: 'rolled-back', reason: 'disk is full' },
    });
  });

  it('should report a committed apply whose history failed afterwards, and remember what it skipped', async () => {
    const { service } = world({
      apply: async () => {
        throw new FleetApplyFailureError({
          kind: 'history-failed-after-commit',
          failedHarness: 'codex',
          reason: 'pool is locked',
          committed: { ...COMMITTED, skipped: [] },
        });
      },
    });
    const staged = await service.propose(REMOVE);
    should(await service.apply(staged.id, OWNER)).match({
      outcome: 'applied',
      apply: { outcome: 'committed-with-history-failure', failedHarness: 'codex' },
    });
  });

  it('should refuse in a sentence when the provisioner throws something that is not an apply failure', async () => {
    const { service } = world({
      apply: async () => {
        throw new Error('the kernel went away');
      },
    });
    const staged = await service.propose(REMOVE);
    const failure = await rejection(service.apply(staged.id, OWNER));
    // C2: the documents landed before the plan failed, so the sentence says they stay written (not only the cause).
    should(failure).match({ code: 'fleet_change_failed' });
    should((failure as Error).message).startWith('the kernel went away; the change to the configuration ');
    should((failure as Error).message).endWith('was made first and is NOT rolled back with the fleet');
  });
});

describe('the first-run executors', () => {
  const setup: AccountChange = { kind: 'setup.import' };
  const clone: AccountChange = { kind: 'clone.import', mode: 'alongside', bundle: {} };

  it('should say plainly that importing or cloning is not available without an executor', async () => {
    const { service } = world();
    should(await rejection(service.propose(setup))).match({
      code: 'fleet_change_refused',
      message: 'Importing a setup is not available on this machine yet.',
    });
    should(await rejection(service.propose(clone))).match({
      code: 'fleet_change_refused',
      message: 'Cloning another machine is not available on this machine yet.',
    });
  });

  it('should describe the setup import when staged and run it for the caller who applies it', async () => {
    const calls: string[] = [];
    const { service } = world({
      overrides: {
        executors: {
          setup: {
            describe: async () => {
              calls.push('describe');
              return 'Import Claude Code.';
            },
            execute: async (_change, caller) => {
              calls.push(`execute agent=${String(caller?.agent)}`);
              return 'Imported Claude Code.';
            },
          },
        },
      },
    });
    const staged = await service.propose(setup);
    should(staged.summary).equal('Import this machine’s setup');
    should(staged.preview).eql({ kind: 'executor', executor: 'setup', description: 'Import Claude Code.' });
    should(await service.apply(staged.id, OWNER)).eql({
      outcome: 'executed',
      executor: 'setup',
      summary: 'Imported Claude Code.',
    });
    should(calls).eql(['describe', 'execute agent=false']);
  });

  it('E3 tells a re-read of a change cut short mid-way what landed, not just that it was already applied', async () => {
    const aborted = new ApiError(499, 'the request ended', 'request_aborted', undefined, {
      landed: ['lessons.yaml'],
    });
    const { service } = world({
      overrides: {
        executors: {
          setup: {
            describe: async () => 'Import Claude Code.',
            execute: async () => {
              throw aborted;
            },
          },
        },
      },
    });
    const staged = await service.propose(setup);

    should(await rejection(service.apply(staged.id, OWNER))).equal(aborted);

    const reread = await rejection(service.read(staged.id));
    should(reread).match({ code: 'fleet_change_consumed' });
    should((reread as Error).message).containEql(
      'Part of this change was applied: lessons.yaml. The rest was not. Review the change again to finish it.',
    );
    should((reread as Error).message).not.containEql('has already been applied');
  });

  it('E3 tells a re-read of a change that failed (not aborted) after a first write what landed and what did not', async () => {
    const failed = new FleetCatalogRefusal(
      'fleet_change_failed',
      'the disk is full. Part of this change was applied.',
      {
        landed: ['lessons.yaml'],
        notLanded: ['voice.yaml', 'the runtimes and fleet files'],
      },
    );
    const { service } = world({
      overrides: {
        executors: {
          setup: {
            describe: async () => 'Import Claude Code.',
            execute: async () => {
              throw failed;
            },
          },
        },
      },
    });
    const staged = await service.propose(setup);

    should(await rejection(service.apply(staged.id, OWNER))).equal(failed);

    const reread = await rejection(service.read(staged.id));
    should(reread).match({ code: 'fleet_change_consumed' });
    should((reread as FleetCatalogRefusal).extra).eql({
      landed: ['lessons.yaml'],
      notLanded: ['voice.yaml', 'the runtimes and fleet files'],
    });
    should((reread as Error).message).containEql(
      'Part of this change was applied: lessons.yaml. The rest was not: voice.yaml, the runtimes and fleet files.',
    );
    should((reread as Error).message).not.containEql('has already been applied');
  });

  it('E3 says "being applied right now" to a read DURING the apply, and the truth once it ended', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const { service } = world({
      overrides: {
        executors: {
          setup: {
            describe: async () => 'Import Claude Code.',
            execute: async () => {
              await gate;
              throw new FleetCatalogRefusal('fleet_change_failed', 'the disk is full.', {
                landed: ['lessons.yaml'],
                notLanded: ['voice.yaml'],
              });
            },
          },
        },
      },
    });
    const staged = await service.propose(setup);
    const applying = rejection(service.apply(staged.id, OWNER));
    await new Promise(resolve => setTimeout(resolve, 5)); // the apply has spent the change and is waiting on the gate

    const during = await rejection(service.read(staged.id));
    should((during as Error).message).containEql('is being applied right now');
    should((during as Error).message).not.containEql('already been applied');
    should((during as FleetCatalogRefusal).extra).eql({ applying: true });

    release();
    await applying;
    const after = await rejection(service.read(staged.id));
    should((after as Error).message).containEql('was only partly applied');
    should((after as FleetCatalogRefusal).extra).eql({ landed: ['lessons.yaml'], notLanded: ['voice.yaml'] });
  });

  it('E3 fix2 settles an abort BEFORE the first write as not applied, so a re-read never says "already applied"', async () => {
    const controller = new AbortController();
    let attempts = 0;
    const { service } = world({
      overrides: {
        executors: {
          setup: {
            describe: async () => 'Import Claude Code.',
            execute: async (_change, caller) => {
              attempts += 1;
              // The request ends while the executor starts, then the first write's own check runs: nothing was written.
              if (attempts === 1) controller.abort();
              caller?.live?.();
              return 'Imported Claude Code.';
            },
          },
        },
      },
    });
    const staged = await service.propose(setup);
    // What the daemon says on the wire, read through the page's own recovery read.
    const client = {
      call: async (_route: string, init?: { params?: Record<string, string> }) => {
        try {
          return await service.read(init?.params?.proposalId ?? '');
        } catch (error) {
          const failure = error as FleetCatalogRefusal;
          throw Object.assign(new Error(failure.message), {
            status: 409,
            code: failure.code,
            body: { error: failure.message, code: failure.code, ...failure.extra },
          });
        }
      },
    } as unknown as RuntimesClient;

    const aborted = await rejection(service.apply(staged.id, OWNER, undefined, { signal: controller.signal }));
    should(aborted).match({ status: 499, code: 'request_aborted' });

    should(await readChangeRecovery(client, staged.id)).eql({ kind: 'not-applied' });
    // Nothing was spent: the same change applies on a retry.
    should(await service.apply(staged.id, OWNER)).eql({
      outcome: 'executed',
      executor: 'setup',
      summary: 'Imported Claude Code.',
    });
    should(await readChangeRecovery(client, staged.id)).eql({ kind: 'applied' });
  });

  it('E3 keeps saying "already applied" for a change that was spent whole', async () => {
    const { service } = world({
      overrides: { executors: { setup: { describe: async () => 'x', execute: async () => 'Done.' } } },
    });
    const staged = await service.propose(setup);
    await service.apply(staged.id, OWNER);
    should(await rejection(service.read(staged.id))).match({
      code: 'fleet_change_consumed',
      message: `fleet proposal "${staged.id}" has already been applied`,
    });
  });
});

describe('a change to one login', () => {
  const signOut: AccountChange = { kind: 'credential.signout', id: 'claude-you' };
  const relabel: AccountChange = { kind: 'credential.label', id: 'claude-you', label: 'Work' };

  it('should report a sign-out that failed with the reason and the login', async () => {
    const { service, changes } = world();
    changes.setOutcome({
      outcome: 'sign-out-failed',
      reason: 'the token store is locked',
      login: sampleLogin('claude-you'),
    });
    const staged = await service.propose(signOut);
    should(await service.apply(staged.id, OWNER)).match({
      outcome: 'sign-out-failed',
      reason: 'the token store is locked',
    });
  });

  it('should say one true thing per sentence when a republish is refused after the login change was saved', async () => {
    let afterApply = false;
    const { service, changes } = world({
      overrides: {
        mint: () => {
          if (afterApply) throw new Error('nothing was changed: no id could be minted');
          return 'an-id';
        },
        modelCatalogs: async () => ({ catalogs: {}, presets: [] }),
      },
    });
    const staged = await service.propose(relabel);
    const apply = changes.apply;
    changes.apply = async id => {
      const result = await apply(id);
      afterApply = true;
      return result;
    };

    const failure = await rejection(service.apply(staged.id, OWNER));

    should(failure).match({ code: 'fleet_change_failed' });
    // The login change is saved; the republish's own "nothing was changed" is about the republish and sits in its own
    // sentence, never after a "the login changed, but …" that it would contradict.
    should((failure as Error).message).match(
      /^the login change is saved\. Republishing the runtimes was refused: nothing was changed: no id could be minted\. Fix that, then apply any change to publish the runtimes again\.$/u,
    );
    should((failure as Error).message).not.match(/changed, but/u);
  });

  it('should say the login change is saved but the runtimes could not be republished', async () => {
    let afterApply = false;
    const { service, changes } = world({
      overrides: {
        document: async () => {
          if (afterApply) throw new Error('the configuration vanished');
          return {
            format: 'present',
            model: MODEL,
            revision: 'rev-1',
            unreadable: [],
            stoodInLogins: [],
            documents: () => [],
          };
        },
        modelCatalogs: async () => ({ catalogs: {}, presets: [] }),
      },
    });
    const staged = await service.propose(relabel);
    const apply = changes.apply;
    changes.apply = async id => {
      const result = await apply(id);
      afterApply = true;
      return result;
    };
    const failure = await rejection(service.apply(staged.id, OWNER));
    should(failure).match({ code: 'fleet_change_failed' });
    should((failure as Error).message).match(/^the login change is saved\. Republishing the runtimes failed: /u);
  });

  // A message with nothing but dots and blanks leaves no reason to name, so the sentence names none (never "refused: .");
  // an empty message is the error's own name, which is a reason.
  const REPUBLISH_REASONS: readonly (readonly [string, string])[] = [
    ['', ': Error'],
    ['.', ''],
    [' ..  ', ''],
  ];
  for (const [said, reason] of REPUBLISH_REASONS) {
    it(`BG-031 n3 should say the republish was refused without an empty reason when its message is ${JSON.stringify(said)}`, async () => {
      let afterApply = false;
      const { service, changes } = world({
        overrides: {
          mint: () => {
            if (afterApply) throw new Error(said);
            return 'an-id';
          },
          modelCatalogs: async () => ({ catalogs: {}, presets: [] }),
        },
      });
      const staged = await service.propose(relabel);
      const apply = changes.apply;
      changes.apply = async id => {
        const result = await apply(id);
        afterApply = true;
        return result;
      };

      const failure = await rejection(service.apply(staged.id, OWNER));

      should((failure as Error).message).equal(
        `the login change is saved. Republishing the runtimes was refused${reason}. Fix that, then apply any change to publish the runtimes again.`,
      );
    });
  }
});
