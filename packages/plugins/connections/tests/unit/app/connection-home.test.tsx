/** The one quiet fact the first page says about how this device reaches a computer, and the card that moved to Settings. */
import { afterEach, describe, expect, test } from 'bun:test';
import { type Mounted, mount, noteClientDaemon, RouterProvider } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { buildConnectionsApp } from '../../../app/index.ts';
import { connectionFootFact } from '../../../app/features/connection/connection-home.ts';
import { chooseConnection, type ConnectionMethod } from '../../../app/lib/connection.ts';
import { browserConnectionHealthEnvironment, DaemonConnectionHealth } from '../../../app/lib/connection-health.ts';
import manifest from '../../../manifest.ts';

const DAEMON = `fy_daemon_${'A'.repeat(43)}`;
const direct: ConnectionMethod = { kind: 'direct', daemonUrl: 'https://box.example' };
const relay: ConnectionMethod = { kind: 'relay', relayUrl: 'https://relay.example', operator: 'hosted' };
const tunnel: ConnectionMethod = { kind: 'tunnel', tunnelUrl: 'https://k3x9.tunnels.example.com' };
const won = (method: ConnectionMethod) => chooseConnection([{ method, reachable: true }]);
const LINE = 'The relay could not be reached, so the address this device paired over carries it.';

describe('connectionFootFact', () => {
  test('says nothing before a carrier has been measured', () => {
    expect(connectionFootFact({ choice: undefined, health: undefined, relayFallback: undefined })).toBeUndefined();
  });

  test('names the carrier that carries it, in plain words', () => {
    const say = (method: ConnectionMethod) =>
      connectionFootFact({ choice: won(method), health: { kind: 'connected' }, relayFallback: undefined });
    expect(say(tunnel)).toEqual({ tone: 'ok', words: 'Connected through the Cloudflare tunnel' });
    expect(say(relay)).toEqual({ tone: 'ok', words: 'Connected through the relay' });
    expect(say(direct)).toEqual({ tone: 'ok', words: 'Connected directly' });
  });

  test('warns, in the card’s own words, while the direct address stands in for the relay', () => {
    expect(connectionFootFact({ choice: won(direct), health: undefined, relayFallback: LINE })).toEqual({
      tone: 'warn',
      words: LINE,
    });
  });

  test('warns while reconnecting, whatever last carried it', () => {
    const fact = connectionFootFact({
      choice: won(relay),
      health: {
        kind: 'reconnecting',
        since: 0,
        attempt: 2,
        nextAttemptAt: null,
        failures: [],
        cause: 'device-offline',
      } as never,
      relayFallback: undefined,
    });
    expect(fact).toEqual({ tone: 'warn', words: 'This device is offline; reconnecting' });
  });

  test('says "Not connected" when a walk ran and nothing carried', () => {
    const choice = chooseConnection([{ method: direct, reachable: false, detail: 'offline' }]);
    expect(connectionFootFact({ choice, health: undefined, relayFallback: undefined })).toEqual({
      tone: 'warn',
      words: 'Not connected',
    });
  });
});

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

describe('the first page place', () => {
  const half = (choice: ReturnType<typeof won> | undefined) => {
    const client = {
      call: async () => ({ carriers: [] }),
      subscribe: () => () => undefined,
    } as unknown as PluginClient;
    noteClientDaemon(client, DAEMON);
    const health = new DaemonConnectionHealth(
      browserConnectionHealthEnvironment({ now: () => 0, schedule: () => () => undefined }),
      async () => undefined,
    );
    return buildConnectionsApp(
      { manifest, client },
      { choice: () => choice, subscribe: () => () => undefined },
      undefined,
      { webrtc: undefined, tunnelSwitch: {} as never, health },
    );
  };

  test('draws one link to the Connection tab, in the quiet-fact look', async () => {
    const Foot = half(won(tunnel)).panels['connection-foot'] as () => never;
    view = await mount(
      <RouterProvider>
        <Foot />
      </RouterProvider>,
    );
    const link = view.container.querySelector('a.fy-quiet');
    expect(link?.textContent).toBe('Connected through the Cloudflare tunnel');
    expect(link?.getAttribute('href')).toContain('/settings/connections/connection');
  });

  test('draws nothing while nothing has been measured', async () => {
    const Foot = half(undefined).panels['connection-foot'] as () => never;
    view = await mount(
      <RouterProvider>
        <Foot />
      </RouterProvider>,
    );
    expect(view.container.innerHTML).toBe('');
  });
});
