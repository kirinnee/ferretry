/**
 * The roll-up's at-rest rule: it is kept on the device (`keep`), no longer `noStore`, and says why beside the route. The
 * list-row and 304 behaviour of the page itself is in wire-routes.test.ts (the roll-up is built from v2 rows here).
 */
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import manifest from '../../../manifest.ts';

test('the roll-up is kept on the device and is no longer noStore, with its at-rest reason written beside it', () => {
  const route = (manifest.actions?.routes ?? []).find(each => each.key === 'GET /v1/agenda/open');
  expect(route?.keep).toBe(true);
  expect(route?.noStore).not.toBe(true);
  const source = readFileSync(new URL('../../../manifest/actions/10-roll-up.actions.ts', import.meta.url), 'utf8');
  expect(source).toContain('AT-REST REASON FOR `keep: true`');
});
