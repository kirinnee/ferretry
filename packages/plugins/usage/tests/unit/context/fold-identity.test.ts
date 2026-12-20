import { expect, test } from 'bun:test';
import { emptyFold } from '../../../daemon/lib/context/fold-state.ts';
import { foldEvents } from '../../../daemon/lib/context/turn-fold.ts';
import { CATALOG, usage } from '../../support/context-fixtures.ts';

test('an elided request identity refuses accounting instead of treating parser notes as distinct requests', () => {
  const fold = emptyFold();
  foldEvents(fold, [usage(1, { requestIdentityUnavailable: true }), usage(2)], CATALOG);
  expect(fold.accountingDoubt).toContain('exact request identity');
  expect(fold.totals).toMatchObject({ calls: 0, costMicros: 0 });
});
