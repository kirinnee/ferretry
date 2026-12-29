import { FakeFerrets } from '../../../../contract/testing/index.ts';
import { FerretIdSchema, FerretConfigFile, FerretStateFile, type FerretId } from '../../../../contract/index.ts';
import { SessionFiles } from '../../../../daemon/modules/session-files.ts';

import { memoryStorage } from '../../../support/daemon/storage.ts';
import { describe, expect, test } from 'bun:test';
import { launchFacts } from '../../../../daemon/lib/ferrets/launch-facts.ts';
import { parseSessionId } from '../../../../daemon/lib/session-id.ts';
import { launchConfig, launchState } from '../session/launch/support.ts';

const ID = parseSessionId('f1');
const LATER = '2027-01-15T09:00:00.000Z';
const read = (config: unknown, state: unknown) =>
  launchFacts({ readConfig: async () => config, readState: async () => state }, ID);

describe('current launch facts', () => {
  test('keeps the newer pane model and the picked effort, using the move keep check helpers', async () => {
    expect(
      await read(
        launchConfig({ model: 'old', launchReasoningEffort: 'low' }),
        launchState({
          observedModel: 'new',
          observedReasoningEffort: 'high',
          observedModelAt: LATER,
        }),
      ),
    ).toEqual({ model: 'new', effort: 'low' });
  });

  test('reads the model picked on a running ferret, not the older report that still names the one before', async () => {
    const documents = {
      readConfig: async () => launchConfig({ model: 'new' }),
      readState: async () =>
        launchState({ observedModel: 'old', observedModelAt: LATER, observedModelEvidenceAt: LATER }),
    };
    expect(await launchFacts(documents, ID)).toEqual({ model: 'old' });
    expect(await launchFacts(documents, ID, () => '2027-01-15T10:00:00.000Z')).toEqual({ model: 'new' });
  });

  test('keeps an exact selector when the harness reports its plain model', async () => {
    expect(
      await read(
        launchConfig({ model: 'opus[1m]' }),
        launchState({
          observedModel: 'opus',
          observedModelAt: LATER,
        }),
      ),
    ).toEqual({ model: 'opus[1m]' });
  });

  test('holds for unknown model, missing or invalid documents, and failed reads', async () => {
    expect(await read(launchConfig({ model: undefined }), launchState())).toBeUndefined();
    expect(await read(undefined, launchState())).toBeUndefined();
    expect(await read(launchConfig({ model: 'old' }), undefined)).toBeUndefined();
    expect(await read({}, {})).toBeUndefined();
    expect(
      await launchFacts(
        {
          readConfig: async () => {
            throw new Error('unreadable');
          },
          readState: async () => launchState(),
        },
        ID,
      ),
    ).toBeUndefined();
    expect(
      await launchFacts(
        {
          readConfig: async () => launchConfig(),
          readState: async () => {
            throw new Error('unreadable');
          },
        },
        ID,
      ),
    ).toBeUndefined();
  });
});

// One public-read contract, run against both the production session-file port and the contract fake.
for (const implementation of ['session-files', 'fake'] as const) {
  describe(implementation + ' launch-facts contract', () => {
    const setup = async () => {
      if (implementation === 'fake') {
        const fake = new FakeFerrets();
        return {
          read: (id: string) => fake.launchFacts(id as FerretId),
          put: (id: string, model: string | undefined, effort?: string) => {
            fake.add({
              id: FerretIdSchema.parse(id),
              ...(model === undefined ? {} : { model }),
              ...(effort === undefined ? {} : { effort }),
            });
          },
        };
      }
      const { storage, folder } = await memoryStorage();
      const files = new SessionFiles({
        storage,
        roots: {
          root: () => {
            throw new Error('unused');
          },
        },
        clock: { now: () => LATER },
        sleep: async () => undefined,
        fleet: () => [],
        log: { warn: () => {} },
      });
      return {
        read: (id: string) => files.port.launchFacts!(id as FerretId),
        put: (id: string, model: string | undefined, effort?: string) => {
          folder.plant(
            FerretConfigFile,
            JSON.stringify({ format: 1, ...launchConfig({ id, model, launchReasoningEffort: effort }) }),
            id,
          );
          folder.plant(FerretStateFile, JSON.stringify({ format: 1, ...launchState({ id }) }), id);
        },
      };
    };
    test('reads public ids including uppercase and boundary length, model and optional effort', async () => {
      const api = await setup();
      for (const id of ['F1', 'A_b-9', 'X'.repeat(128), 'f1']) {
        expect(FerretIdSchema.safeParse(id).success).toBe(true);
        api.put(id, 'model[1m]', 'high');
        expect(await api.read(id)).toEqual({ model: 'model[1m]', effort: 'high' });
        api.put(id, 'model');
        expect(await api.read(id)).toEqual({ model: 'model' });
        api.put(id, undefined);
        expect(await api.read(id)).toBeUndefined();
      }
    });
    test('is total for absent and invalid ids', async () => {
      const api = await setup();
      for (const id of ['unknown', '../escape', '', 'X'.repeat(129)]) expect(await api.read(id)).toBeUndefined();
    });
  });
}
