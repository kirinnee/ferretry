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

test('a decision keeps ITS read as the ferret’s snapshot, spent by its launch; the shared set grows past it', async () => {
  let answer: readonly string[] | Error = ['A_API_KEY'];
  const catalog = providerCatalog(async () => {
    if (answer instanceof Error) throw answer;
    return answer;
  });
  expect(catalog.launchSnapshot('f1')).toEqual([]); // no decision, no read of its own
  expect(await catalog.decide('f1')).toEqual(['A_API_KEY']);
  answer = ['B_API_KEY'];
  await catalog.decide('f2'); // another ferret's decision grows the shared set
  expect(catalog.names()).toEqual(['A_API_KEY', 'B_API_KEY']);
  expect(catalog.launchSnapshot('f1')).toEqual(['A_API_KEY']); // still its own
  expect(catalog.launchSnapshot('f1')).toEqual([]); // spent
  expect(catalog.launchSnapshot('f2')).toEqual(['A_API_KEY', 'B_API_KEY']);
  answer = new Error('unreadable');
  expect(await catalog.decide('f3')).toEqual(['A_API_KEY', 'B_API_KEY']); // an unreadable read keeps what was known
});

test('a decision again replaces the ferret’s snapshot, and refused starts cannot pile up snapshots without bound', async () => {
  let n = 0;
  const catalog = providerCatalog(async () => [`N${n++}_API_KEY`]);
  await catalog.decide('f1');
  await catalog.decide('f1');
  expect(catalog.launchSnapshot('f1')).toEqual(['N0_API_KEY', 'N1_API_KEY']);
  for (let i = 0; i < 300; i++) await catalog.decide(`g${i}`);
  expect(catalog.launchSnapshot('g0')).toEqual([]); // pushed out
  expect(catalog.launchSnapshot('g299')).toHaveLength(302);
});
