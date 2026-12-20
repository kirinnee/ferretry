import { expect, test } from 'bun:test';
import { providerCatalog } from '../../daemon/lib/provider-catalog.ts';

test('the catalog names are read on refresh, only ever grow, and an unreadable read keeps what was known', async () => {
  let answer: readonly string[] | Error = ['A_API_KEY'];
  const catalog = providerCatalog(async () => {
    if (answer instanceof Error) throw answer;
    return answer;
  });
  expect(catalog.names()).toEqual([]);
  expect(await catalog.refresh()).toEqual(['A_API_KEY']);
  answer = ['B_API_KEY', 'A_API_KEY'];
  expect(await catalog.refresh()).toEqual(['A_API_KEY', 'B_API_KEY']);
  answer = new Error('unreadable');
  expect(await catalog.refresh()).toEqual(['A_API_KEY', 'B_API_KEY']);
  answer = [];
  expect(await catalog.refresh()).toEqual(['A_API_KEY', 'B_API_KEY']);
  expect(catalog.names()).toEqual(['A_API_KEY', 'B_API_KEY']);
});

test('settled is false until a read succeeds, and a failed read does not settle it', async () => {
  let answer: readonly string[] | Error = new Error('unreadable');
  const catalog = providerCatalog(async () => {
    if (answer instanceof Error) throw answer;
    return answer;
  });
  expect(catalog.settled()).toBe(false);
  await catalog.refresh();
  expect(catalog.settled()).toBe(false);
  answer = [];
  await catalog.refresh();
  expect(catalog.settled()).toBe(true);
});
