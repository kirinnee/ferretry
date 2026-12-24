import { describe, expect, test } from 'bun:test';
import { FERRET_MARKS } from '@ferretry/kernel/contract';
import { err, ok } from '@ferretry/std';
import { fenced, ferretId } from '../../../../../contract/testing/index.ts';
import { paneVariables } from '../../../../../daemon/lib/ferrets/launch-steps.ts';
import { stateHomeStore, type StateHomeNeeds } from '../../../../../daemon/lib/ferrets/session-stores/state-home.ts';

const WREN = ferretId('wren');

function world(over: Partial<StateHomeNeeds> = {}) {
  const asked: string[] = [];
  const unnamed: string[] = [];
  const store = stateHomeStore({
    root: ferret => ({ resolve: name => ok(fenced(`/srv/other-home/state/sessions/${ferret}/${name}`)) }),
    homeHolding: async path => {
      asked.push(path);
      return '/srv/other-home';
    },
    unnamed: ferret => unnamed.push(ferret),
    ...over,
  });
  return { asked, unnamed, store };
}

describe('the home a pane is handed', () => {
  test('is the one that holds the ferret’s own folder, as FY_HOME', async () => {
    const w = world();
    expect(await paneVariables([w.store], WREN)).toEqual({ FY_HOME: '/srv/other-home' });
    expect(w.asked).toEqual(['/srv/other-home/state/sessions/wren/.']);
    expect(w.unnamed).toEqual([]);
  });

  test.each<[string, Partial<StateHomeNeeds>]>([
    ['no home holds the folder', { homeHolding: async () => undefined }],
    ['the fence throws', { homeHolding: async () => Promise.reject(new Error('no fence')) }],
    ['the folder cannot be named', { root: () => ({ resolve: () => err('outside') }) }],
  ])('%s: the launch goes on without it, and that is said once', async (_name, over) => {
    const w = world(over);
    expect(await paneVariables([w.store], WREN)).toEqual({});
    expect(w.unnamed).toEqual(['wren']);
  });

  test('is no mark of a ferret: a person sets FY_HOME too, and must not be taken for one', () => {
    expect(new Set<string>(FERRET_MARKS).has('FY_HOME')).toBe(false);
  });
});
