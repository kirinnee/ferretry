import { expect, test } from 'bun:test';
import type { ScratchDirectory } from '../../../contract/ports.ts';
import { fakeHelperChannel } from '../../../testing/index.ts';

const SERVER = 'https://index.docker.io/v1/';
const folder = { path: '/tmp/x' } as ScratchDirectory;
const helper = { program: '/x/fy', check: { argv: [], expected: '' }, verify: async () => true };

test('the fake plays the real request and delivery rules over the plugin’s own answer', async () => {
  const fake = fakeHelperChannel();
  const refused: string[] = [];
  const channel = await fake.open(folder, {
    helper,
    server: SERVER,
    maxDeliveries: 1,
    deadlineMs: 1000,
    refused: reason => refused.push(reason),
  });
  const seen: string[] = [];
  channel.serve(async request => {
    seen.push(request.server);
    return new TextEncoder().encode('secret');
  });
  channel.parent({ pid: 42 });
  const only = fake.channels[0]!;
  expect(only.parent).toBe(42);
  expect(String(channel.path)).toBe('/tmp/x/h.sock');
  expect(await only.ask('list')).toBeUndefined();
  expect(await only.ask('get https://evil.example/')).toBeUndefined();
  expect(new TextDecoder().decode(await only.ask(`get ${SERVER}`))).toBe('secret');
  expect(await only.ask(`get ${SERVER}`)).toBeUndefined();
  expect(seen).toEqual([SERVER]);
  expect(refused).toEqual(['server', 'deliveries']);
  await channel.close();
  expect(only.closed).toBe(true);
  expect(await only.ask(`get ${SERVER}`)).toBeUndefined();
});

test('a close while the answer is made writes nothing, and a channel nobody serves answers nothing', async () => {
  const fake = fakeHelperChannel();
  const channel = await fake.open(folder, { helper, server: SERVER, maxDeliveries: 2, deadlineMs: 1000 });
  expect(await fake.channels[0]!.ask(`get ${SERVER}`)).toBeUndefined();
  channel.serve(async () => {
    await channel.close();
    return new TextEncoder().encode('late');
  });
  expect(await fake.channels[0]!.ask(`get ${SERVER}`)).toBeUndefined();
});
