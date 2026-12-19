/**
 * `FY_RELAY_DIRECTORY_ORIGIN` as the kernel hands it over (`kernel.relayDirectory`): `off` asks no directory and no
 * tunnel service, a named origin is the one asked, unset asks the build's hosted directory. Every fetch is recorded.
 */
import { describe, expect, test } from 'bun:test';
import type { Carrier, RelayDirectoryChoice } from '@ferretry/kernel/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '../../../../../core/kernel/testing/host.ts';
import { HOSTED_RELAY_DIRECTORY_ORIGIN } from '../../../contract/index.ts';
import { buildConnections, kernelConnectionBindings } from '../../../daemon/index.ts';
import manifest from '../../../manifest.ts';
import { FakeSessions } from '../../support/sessions.ts';

const STUB_ORIGIN = 'http://127.0.0.1:9';

/** Boots the real half with the choice, runs discovery and tries to bring a switched-on tunnel up; returns every URL fetched. */
async function fetchedWith(choice: RelayDirectoryChoice): Promise<readonly string[]> {
  const fetched: string[] = [];
  let half: ReturnType<typeof buildConnections> | undefined;
  const plugin = implementDaemon(manifest, {
    build: ctx => (half = buildConnections(ctx, kernelConnectionBindings(ctx.kernel))),
  });
  const host = await testHost({
    plugins: [plugin],
    relayDirectory: choice,
    config: { 'connections.yaml': { tunnel: { enabled: true } } },
    spawn: (): never => {
      throw new Error('no real child in this test');
    },
    fetch: url => {
      fetched.push(url.href);
      return new Response('{}', { status: 404 });
    },
  });
  const controller = new AbortController();
  await host.runJob('relay-discovery');
  await (half!.hooks['carriers:tunnel'] as Carrier).start(new FakeSessions(), controller.signal);
  await host.clock.advance(1);
  await Bun.sleep(10);
  controller.abort();
  await host.stop();
  return fetched;
}

describe('the relay directory switch reaches the Connections half', () => {
  test('off asks no directory and no tunnel service: nothing at all is fetched', async () => {
    expect(await fetchedWith({ kind: 'off' })).toEqual([]);
  });

  test('a named origin replaces the hosted one: the bindings carry it and nothing reaches the hosted directory', async () => {
    let bound: ReturnType<typeof kernelConnectionBindings> | undefined;
    const plugin = implementDaemon(manifest, {
      build: ctx => {
        bound = kernelConnectionBindings(ctx.kernel);
        return buildConnections(ctx, bound);
      },
    });
    const host = await testHost({ plugins: [plugin], relayDirectory: { kind: 'origin', origin: STUB_ORIGIN } });
    expect(bound).toMatchObject({ directoryOrigin: STUB_ORIGIN });
    expect(bound?.noDirectory).toBeUndefined();
    await host.stop();
    // The kernel only lets Connections reach the hosts its manifest declares, so a stub is refused rather than dialled.
    const fetched = await fetchedWith({ kind: 'origin', origin: STUB_ORIGIN });
    expect(fetched.some(url => url.startsWith(HOSTED_RELAY_DIRECTORY_ORIGIN))).toBe(false);
  });

  test('off is carried as noDirectory, with no origin', async () => {
    let bound: ReturnType<typeof kernelConnectionBindings> | undefined;
    const plugin = implementDaemon(manifest, {
      build: ctx => {
        bound = kernelConnectionBindings(ctx.kernel);
        return buildConnections(ctx, bound);
      },
    });
    const host = await testHost({ plugins: [plugin], relayDirectory: { kind: 'off' } });
    expect(bound?.noDirectory).toBe(true);
    expect(bound?.directoryOrigin).toBeUndefined();
    await host.stop();
  });

  test('unset asks the hosted directory (and its tunnel service)', async () => {
    const fetched = await fetchedWith({ kind: 'hosted' });
    expect(fetched.length).toBeGreaterThan(0);
    expect(fetched.every(url => url.startsWith(HOSTED_RELAY_DIRECTORY_ORIGIN))).toBe(true);
  });
});
