import { describe, expect, test } from 'bun:test';
import type { FerretRecord } from '../../../../../contract/index.ts';
import { ferretId } from '../../../../../contract/testing/index.ts';
import { HOME_UNNAMED, stateHomeGuard, stateHomeStore } from '../../../../../daemon/features/state-home.feature.ts';
import { beforePane, LaunchStepRegistry, paneVariables } from '../../../../../daemon/lib/ferrets/launch-steps.ts';

describe('the home a ferret belongs to', () => {
  const store = (homeHolding: (path: string) => Promise<string | undefined>) =>
    stateHomeStore({ ownFile: ferret => `/homes/five/state/sessions/${ferret}/question-asked.json`, homeHolding });

  test('is handed to its pane by name, as the kernel spells it for the ferret’s own folder', async () => {
    const asked: string[] = [];
    const held = store(async path => {
      asked.push(path);
      return '/homes/five';
    });
    const registry = new LaunchStepRegistry();
    registry.paneVariable(held);
    expect(await paneVariables(registry.stores(), ferretId('f1'))).toEqual({ FY_HOME: '/homes/five' });
    expect(asked).toEqual(['/homes/five/state/sessions/f1/question-asked.json']);
  });

  test('a home that cannot be named refuses the start: the client in the pane would ask another daemon', async () => {
    const guard = (homeHolding: (path: string) => Promise<string | undefined>) =>
      beforePane([stateHomeGuard({ ownFile: ferret => `/homes/five/${ferret}`, homeHolding })], {
        record: { id: ferretId('f1') } as FerretRecord,
        conversation: undefined,
      });
    expect((await guard(async () => '/homes/five')).ok).toBe(true);
    const refused = await guard(async () => {
      throw new Error('FIXTURE_SECRET no fence');
    });
    expect(refused).toEqual({ ok: false, error: { code: 'failed', reason: HOME_UNNAMED } });
  });
});
