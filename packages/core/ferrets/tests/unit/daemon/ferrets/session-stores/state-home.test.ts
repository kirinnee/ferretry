import { describe, expect, test } from 'bun:test';
import { err, ok } from '@ferretry/std';
import { ferretId } from '../../../../../contract/testing/index.ts';
import { HOME_UNNAMED, stateHomeStore } from '../../../../../daemon/features/state-home.feature.ts';
import { LaunchStepRegistry, paneVariables } from '../../../../../daemon/lib/ferrets/launch-steps.ts';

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
    expect(await paneVariables(registry.stores(), ferretId('f1'))).toEqual(ok({ FY_HOME: '/homes/five' }));
    expect(asked).toEqual(['/homes/five/state/sessions/f1/question-asked.json']);
  });

  test('a home that cannot be named refuses the start: the client in the pane would ask another daemon', async () => {
    const failing = store(async () => {
      throw new Error('FIXTURE_SECRET no fence');
    });
    expect(await paneVariables([failing], ferretId('f1'))).toEqual(err(HOME_UNNAMED));

    const outside = store(async () => undefined);
    expect(await paneVariables([outside], ferretId('f1'))).toEqual(err(HOME_UNNAMED));
  });
});
