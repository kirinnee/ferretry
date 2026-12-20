import { describe, expect, test } from 'bun:test';
import { launchFacts } from '../../../../daemon/lib/ferrets/launch-facts.ts';
import { parseSessionId } from '../../../../daemon/lib/session-id.ts';
import { launchConfig, launchState } from '../session/launch/support.ts';

const ID = parseSessionId('f1');
const LATER = '2027-01-15T09:00:00.000Z';
const read = (config: unknown, state: unknown) =>
  launchFacts({ readConfig: async () => config, readState: async () => state }, ID);

describe('current launch facts', () => {
  test('keeps newer pane model and effort, using the move keep check helpers', async () => {
    expect(
      await read(
        launchConfig({ model: 'old', launchReasoningEffort: 'low' }),
        launchState({
          observedModel: 'new',
          observedReasoningEffort: 'high',
          observedModelAt: LATER,
        }),
      ),
    ).toEqual({ model: 'new', effort: 'high' });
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
