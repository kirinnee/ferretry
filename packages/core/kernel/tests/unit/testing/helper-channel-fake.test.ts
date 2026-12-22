import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import type { FencedPath } from '../../../contract/bound.ts';
import type { BoundProgram, HelperChannelSpec, ScratchDirectory } from '../../../contract/ports.ts';
import { fakeHelperChannel, realScratch } from '../../../testing/index.ts';

const SERVER = 'https://index.docker.io/v1/';
const folder = {
  path: '/tmp/x' as FencedPath,
  anchored: (rel?: string) => (rel === undefined ? '/proc/1/fd/3' : `/proc/1/fd/3/${rel}`) as FencedPath,
} as ScratchDirectory;
const helper: BoundProgram = {
  program: '/x/fy',
  identity: { device: 1n, inode: 2n },
  check: { argv: [], expected: '' },
  verify: async () => true,
};
const spec = (refused: HelperChannelSpec['refused'], max: 1 | 2 = 1): HelperChannelSpec => ({
  helper,
  server: SERVER,
  maxDeliveries: max,
  deadlineMs: 1000,
  arguments: ['docker-credential-fy', 'get'],
  environment: [{ name: 'PATH' }],
  refused,
});

test('the fake plays the real request and delivery rules over the plugin’s own answer', async () => {
  const fake = fakeHelperChannel();
  const refused: string[] = [];
  const channel = await fake.open(
    folder,
    spec(reason => void refused.push(reason)),
  );
  const seen: string[] = [];
  channel.serve(async request => {
    seen.push(request.server);
    return new TextEncoder().encode('secret');
  });
  channel.parent({ pid: 42 });
  const only = fake.channels[0]!;
  expect(only.parent).toBe(42);
  expect(String(channel.path)).toBe('/proc/1/fd/3/h.sock');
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

test('the fake records what the plugin sealed and checks nothing of it', async () => {
  const fake = fakeHelperChannel();
  const channel = await fake.open(
    folder,
    spec(() => undefined),
  );
  const sealed = { directories: ['bin'], helper: 'bin/h', files: [] };
  await channel.seal(sealed);
  expect(fake.channels[0]!.sealed).toBe(sealed);
});

test('a close while the answer is made writes nothing, and a channel nobody serves answers nothing', async () => {
  const fake = fakeHelperChannel();
  const refused: string[] = [];
  const channel = await fake.open(
    folder,
    spec(reason => void refused.push(reason), 2),
  );
  expect(await fake.channels[0]!.ask(`get ${SERVER}`)).toBeUndefined();
  expect(refused).toEqual(['unserved']);
  channel.serve(async () => {
    await channel.close();
    return new TextEncoder().encode('late');
  });
  expect(await fake.channels[0]!.ask(`get ${SERVER}`)).toBeUndefined();
});

test('the fake names a program path under the folder, and realScratch opens and removes a real private folder', async () => {
  const channel = await fakeHelperChannel().open(
    folder,
    spec(() => undefined),
  );
  expect(String(channel.program)).toBe('/proc/1/fd/3/fake-helper-program');
  const real = await realScratch('fy-fake-').open();
  expect(existsSync(real.path)).toBe(true);
  expect(real.path).toContain('fy-fake-');
  await real.close();
  expect(existsSync(real.path)).toBe(false);
});
