import { describe, expect, test } from 'bun:test';
import { FERRET_MARKS } from '@ferretry/kernel/contract';
import { ok } from '@ferretry/std';
import { fenced } from '../../../../contract/testing/index.ts';
import { RESERVED_PANE_VARIABLES } from '../../../../daemon/lib/ferrets/launch-steps.ts';
import { paneFileStores } from '../../../../daemon/lib/ferrets/session-stores/pane-files.ts';

describe('the marks of a ferret', () => {
  test('hold everything a launch sets in every pane, so the client and Terminals miss none', () => {
    const stores = paneFileStores({
      root: ferret => ({ resolve: name => ok(fenced(`/sessions/${ferret}/${name}`)) }),
      ensureMediaFolder: async () => {},
    });
    const marks = new Set<string>(FERRET_MARKS);
    const handed = [...RESERVED_PANE_VARIABLES, ...stores.map(store => store.variable)];
    expect(handed.filter(name => !marks.has(name))).toEqual([]);
  });
});
