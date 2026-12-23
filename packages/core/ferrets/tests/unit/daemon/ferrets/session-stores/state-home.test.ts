import { describe, expect, test } from 'bun:test';
import { ferretId } from '../../../../../contract/testing/index.ts';
import { stateHomeStore } from '../../../../../daemon/features/state-home.feature.ts';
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
    expect(await paneVariables(registry.stores(), ferretId('f1'))).toEqual({ FY_HOME: '/homes/five' });
    expect(asked).toEqual(['/homes/five/state/sessions/f1/question-asked.json']);
  });

  test('is left out, and the launch goes on, when the kernel cannot say it', async () => {
    expect(await paneVariables([store(async () => undefined)], ferretId('f1'))).toEqual({});
    const failing = store(async () => {
      throw new Error('FIXTURE no fence');
    });
    expect(await paneVariables([failing], ferretId('f1'))).toEqual({});
  });
});
