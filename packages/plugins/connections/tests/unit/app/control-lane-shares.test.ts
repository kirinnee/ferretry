/**
 * What the tunnel question and the tunnel switch ride (`docs/relay-protocol.md` §15, "Switching is carrier control"):
 * never the tunnel, and no session of their own while the page's requests already travel the relay. The page's real
 * transports and router.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import type { BrowserSocket } from '../../../app/adapters/browser-relay-dial.ts';
import type { ScriptedHost } from '../../support/browser-network.ts';
import { carriedOver, type Rig, rig } from '../../support/router-rig.ts';

const TUNNEL = 'k3x9.tunnels.example.com';
const RELAY = 'relay.example.test';
const GET = { method: 'GET', path: '/v1/tunnel' };
const OFF = { method: 'PUT', path: '/v1/tunnel', body: { enabled: false } };

describe('the tunnel question and its switch', () => {
  let r: Rig | undefined;
  afterEach(() => r?.fx.layer.close());

  /** A page whose requests travel `on`; `cut` ends every socket it holds, the way a lost network does. */
  const page = async (on: 'relay' | 'tunnel') => {
    const hosts: Record<string, ScriptedHost> = {
      [TUNNEL]: on === 'tunnel' ? { kind: 'carries', carrier: 'tunnel' } : { kind: 'dead' },
      [RELAY]: { kind: 'carries', carrier: 'relay' },
    };
    const sockets: BrowserSocket[] = [];
    const made = await rig(
      hosts,
      [
        { kind: 'tunnel', url: `https://${TUNNEL}` },
        { kind: 'relay', url: `wss://${RELAY}` },
      ],
      'auto',
      null,
      network => url => {
        const socket = network.openSocket(url);
        sockets.push(socket);
        return socket;
      },
    );
    r = made;
    const transport = await made.connect();
    if (transport === undefined) throw new Error('no transport');
    expect((await transport.request({ method: 'GET', path: '/v1/carriers' })).status).toBe(200);
    expect(carriedOver(made.fx)).toEqual([`/v1/carriers ${on}`]);
    const cut = (): void => {
      for (const socket of sockets.splice(0)) socket.close(1006, 'cut');
    };
    return { made, transport, hosts, cut, dialled: () => made.network.dialled.length };
  };
  const last = (made: Rig): string | undefined => carriedOver(made.fx).at(-1);

  test('rides the request session a page on the relay already has, and dials nothing', async () => {
    const { made, transport, dialled } = await page('relay');
    const before = dialled();
    expect((await transport.request(GET)).status).toBe(200);
    expect((await transport.request(OFF)).status).toBe(200);
    expect(dialled()).toBe(before);
    expect(last(made)).toBe('/v1/tunnel relay');
  });

  test('keeps a session of its own over the relay while the page is on the tunnel', async () => {
    const { made, transport, dialled } = await page('tunnel');
    const before = dialled();
    await transport.request(GET);
    expect(dialled()).toBe(before + 1);
    expect(last(made)).toBe('/v1/tunnel relay');
  });

  test('a borrowed session that is gone hands over to the lane’s own relay session, never to the tunnel', async () => {
    const { made, transport, hosts, cut } = await page('relay');
    hosts[TUNNEL] = { kind: 'carries', carrier: 'tunnel' };
    cut();
    // The page has heard of the end; the next test asks in the very moment of it.
    await new Promise(resolve => setTimeout(resolve, 15));
    expect((await transport.request(OFF)).status).toBe(200);
    expect(last(made)).toBe('/v1/tunnel relay');
  });

  test('one that ends while the switch is on its way never sends it over the tunnel, nor twice', async () => {
    const { made, transport, hosts, cut } = await page('relay');
    hosts[TUNNEL] = { kind: 'carries', carrier: 'tunnel' };
    const sent = transport.request(OFF).then(
      answer => answer.status,
      () => 'lost',
    );
    cut();
    expect([200, 'lost']).toContain(await sent);
    const switched = carriedOver(made.fx).filter(line => line.startsWith('/v1/tunnel'));
    expect(switched.length).toBeLessThanOrEqual(1);
    expect(switched).not.toContain('/v1/tunnel tunnel');
  });
});
