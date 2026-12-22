import { expect, test } from 'bun:test';
import type { ChannelKind } from '../../../../contract/index.ts';
import { additivesFixture } from './additives-fixture.ts';

test('a facade without the harness capability offers no admission read', async () => {
  const f = additivesFixture();
  expect((await f.service.harness(f.id))!.deliveryChannel).toBeUndefined();
});

test('the bound admission read asks the current harness for this ferret, without caching a setting', async () => {
  const f = additivesFixture();
  const seen: string[] = [];
  let channel: ChannelKind | undefined = 'app-server';
  Object.defineProperty(f.harness, 'deliveryChannel', {
    configurable: true,
    value: async (id: string) => {
      seen.push(id);
      return channel;
    },
  });
  const bound = (await f.service.harness(f.id))!;
  expect(await bound.deliveryChannel?.()).toBe('app-server');
  channel = 'typed';
  expect(await bound.deliveryChannel?.()).toBe('typed');
  channel = undefined;
  expect(await bound.deliveryChannel?.()).toBeUndefined();
  expect(seen).toEqual([f.id, f.id, f.id]);
  Object.defineProperty(f.harness, 'deliveryChannel', {
    value: async () => {
      throw new Error('invented launch read failure');
    },
  });
  expect(await bound.deliveryChannel?.()).toBeUndefined();
  Object.defineProperty(f.ports, 'harness', { value: () => undefined });
  expect(await bound.deliveryChannel?.()).toBeUndefined();
});
