/**
 * docs/upgrade-step.md: `label` and `withoutRuntime` are new optional keys, so no format moves. This opens the files as the build
 * before wrote them (shapes of commit dd50b3eb04: no `label` in a runtime file, no `withoutRuntime` in `runtimes.yaml`) and finds
 * everything as it was: the same documents parse, the model holds neither key, and a change that touches nothing rewrites no file.
 */
import { describe, expect, it } from 'bun:test';
import type { ConfigCollectionDef, ConfigFileDef } from '@ferretry/kernel/contract';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { RuntimeFileSchema, RuntimesFileSchema } from '../../../contract/index.ts';
import { runtimesConfigFiles } from '../../../daemon/adapters/runtimes-config-files.ts';
import { ownedFileEdits } from '../../../daemon/lib/account/runtimes-edits.ts';
import { deriveAccountChange } from '../../../daemon/lib/service/mutations.ts';
import type { AccountModel } from '../../../daemon/lib/account/schema.ts';
import { memoryPins, TEST_MODEL_SOURCES } from '../../support/starters.ts';
import { KIT_OWNERS } from '../../support/real-kits.ts';

/** The files as the build before wrote them. */
const OLD = {
  'runtimes.yaml': { defaultRuntime: 'claude-default', autoResume: false, browserPorts: 'per-user' },
  runtimes: {
    'claude-default': { login: 'claude-you', profile: 'default', namedByOwner: true },
    'claude-fast': { login: 'claude-you', profile: 'default', channel: 'typed', compactAt: 'auto' },
  },
  profiles: { default: { contents: ['modelSets/heavy'] } },
  'model-sets': { heavy: { models: ['claude-opus-5-5'], default: 'claude-opus-5-5' } },
} as const;

const load = async () =>
  await runtimesConfigFiles({
    pins: memoryPins(),
    config: {
      collection: (def: ConfigCollectionDef<unknown>) =>
        new Map(
          Object.entries(
            (OLD as unknown as Record<string, Record<string, unknown>>)[
              (def as never as { collection: string }).collection
            ] ?? {},
          ),
        ),
      file: (_def: ConfigFileDef<unknown>) => OLD['runtimes.yaml'],
    } as never,
    logins: {
      list: async () => ({
        format: 1 as const,
        machine: 'm',
        logins: [sampleLogin('claude-you', { store: 'ferretry' })],
      }),
      environmentTemplates: async () => [],
      modelSources: async () => TEST_MODEL_SOURCES,
    },
    components: KIT_OWNERS,
    within: work => work,
  });

describe('files written before label and withoutRuntime', () => {
  it('parse as they were, with neither key added', () => {
    expect(RuntimesFileSchema.parse(OLD['runtimes.yaml'])).toEqual(OLD['runtimes.yaml']);
    for (const file of Object.values(OLD.runtimes)) expect(RuntimeFileSchema.parse(file)).toEqual(file);
  });

  it('open to a model that holds neither key, and no edit moves them to a rewrite', async () => {
    const files = await load();
    const loaded = await files.load();
    const model = loaded.evaluation.effective.model as AccountModel;
    expect(model.machine.withoutRuntime).toBeUndefined();
    expect(Object.values(model.runtimes).some(runtime => runtime.label !== undefined)).toBe(false);
    expect(ownedFileEdits(model, model)).toEqual([]);
    expect(files.editsFor(loaded, model, new Map())).toEqual([]);
  });

  it('write nothing for a change that moves nothing (the machine settings sent back as they stand)', async () => {
    const files = await load();
    const loaded = await files.load();
    const model = loaded.evaluation.effective.model as AccountModel;
    const same = deriveAccountChange(
      model,
      {
        kind: 'machine.settings',
        defaultRuntime: 'claude-default',
        browserPorts: 'per-user',
        browserFirewallFailure: 'warn',
        autoResume: false,
      },
      { machineName: 'box', runningSessions: 0 },
    );
    expect(same.summary).toBe('Keep machine settings the same');
    expect(files.editsFor(loaded, same.model, new Map())).toEqual([]);
  });
});
