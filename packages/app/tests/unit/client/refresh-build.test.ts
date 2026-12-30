import { describe, expect, test } from 'bun:test';
import { DaemonClient } from '../../../src/client/daemon-client.ts';
import { CORE, FakeTransport, inventoryOf, json } from './fixtures.ts';

/** A daemon whose health answers are handed out by the test: each asking waits for its own answer. */
const held = () => {
  const waiting: ((build: number) => void)[] = [];
  const transport = new FakeTransport(async request => {
    if (request.path === '/v1/plugins') return json(inventoryOf(CORE));
    if (request.path !== '/v1/health') return json({}, 404);
    const build = await new Promise<number>(resolve => waiting.push(resolve));
    return json({ protocol: 1, version: '5.0.0', build });
  });
  return { transport, waiting };
};

const started = async (): Promise<{ client: DaemonClient } & ReturnType<typeof held>> => {
  const world = held();
  const client = new DaemonClient({ transport: world.transport, surfaces: CORE, rereadAfterMs: [] });
  const start = client.start();
  await Bun.sleep(0);
  world.waiting.shift()?.(1);
  await start;
  return { client, ...world };
};

describe('a page that knows its computer was changed asks only which build it is', () => {
  test('nothing but the health is asked, and the build it says is the one the client knows then', async () => {
    const { client, transport, waiting } = await started();
    const before = transport.paths().length;
    const asked = client.refreshBuild();
    await Bun.sleep(0);
    waiting.shift()?.(3);
    await asked;
    expect(transport.paths().slice(before)).toEqual(['GET /v1/health']);
    expect(client.daemonBuild).toBe(3);
    client.stop();
  });

  test('of two askings the newer owns the answer: an older one that comes late never puts the old build back', async () => {
    const { client, waiting } = await started();
    const first = client.refreshBuild();
    const second = client.refreshBuild();
    await Bun.sleep(0);
    waiting[1]?.(3);
    await second;
    waiting[0]?.(2);
    await first;
    expect(client.daemonBuild).toBe(3);
    client.stop();
  });

  test('a client that is stopped asks nothing', async () => {
    const { client, transport } = await started();
    client.stop();
    const before = transport.paths().length;
    await client.refreshBuild();
    expect(transport.paths().length).toBe(before);
  });
});
