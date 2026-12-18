import { afterEach, describe, expect, test } from 'bun:test';
import type { ServerWebSocket } from 'bun';
import type { CarrierKey } from '../../../contract/ids.ts';
import { isSessionEnd, type CarrierLink } from '../../../contract/session.ts';
import { dialDirect, directLinkUrl, type DirectSocket } from '../../../host/link/adapters/direct-carrier.ts';
import { openHostLink } from '../../../host/link/lib/open-link.ts';
import { SessionClient, type ClientCarrier } from '../../../host/session/client/lib/client.ts';
import { toBase64Url } from '../../../host/session/index.ts';
import { relayCrypto } from '../../unit/host-session/identities.ts';
import { hostKey, makeLinkRig, type LinkRig, until } from '../../unit/link/rig.ts';

interface Daemon {
  readonly rig: LinkRig;
  readonly address: string;
  readonly sockets: ServerWebSocket<{ link: CarrierLink }>[];
  readonly stop: () => void;
}

const running: (() => void)[] = [];
afterEach(() => {
  for (const stop of running.splice(0)) stop();
});

/** A real loopback WebSocket server in front of the real session layer: the daemon's direct listener, reduced to its seam. */
async function daemon(): Promise<Daemon> {
  const rig = await makeLinkRig({ raw: true });
  const sockets: Daemon['sockets'] = [];
  const server = Bun.serve<{ link: CarrierLink }>({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request, bound) =>
      bound.upgrade(request, { data: { link: undefined as never } }) ? undefined : new Response('no', { status: 400 }),
    websocket: {
      open: ws => {
        const link = rig.layer.open('direct' as CarrierKey);
        ws.data.link = link;
        sockets.push(ws);
        const pump = (): void => {
          for (;;) {
            const next = link.outbound.next();
            if (next === undefined) return;
            if (isSessionEnd(next)) {
              ws.close(next.code, next.reason);
              return;
            }
            ws.send(next.bytes);
          }
        };
        link.outbound.onReady(pump);
      },
      message: (ws, message) => {
        if (typeof message === 'string') return;
        ws.data.link.inbound(new Uint8Array(message));
      },
      close: ws => ws.data.link.closed('the socket closed'),
    },
  });
  const stop = (): void => void server.stop(true);
  running.push(stop);
  return { rig, address: `http://127.0.0.1:${server.port}`, sockets, stop };
}

const dial = (address: string, daemonId: string): Promise<ClientCarrier | undefined> =>
  dialDirect(address, daemonId, url => new WebSocket(url) as unknown as DirectSocket);

describe('the direct carrier over a real WebSocket', () => {
  test('the session url follows the address scheme', () => {
    expect(directLinkUrl('http://10.0.0.5', 'fy_daemon_x')).toBe('ws://10.0.0.5/v1/rendezvous/fy_daemon_x/client');
    expect(directLinkUrl('https://box.example', 'fy_daemon_x')).toBe(
      'wss://box.example/v1/rendezvous/fy_daemon_x/client',
    );
  });

  test('a host link opens over it, carries bytes both ways, and a close ends it once', async () => {
    // Arrange
    const d = await daemon();
    const key = await hostKey();
    d.rig.mode.keys.set(key.linkId, key.spki);
    const carrier = await dial(d.address, d.rig.daemonId);
    if (carrier === undefined) throw new Error('the socket did not open');
    const client = new SessionClient({ crypto: relayCrypto, daemonId: d.rig.daemonId, carrier });
    const ends: number[] = [];
    carrier.onEnd(end => ends.push(end.code));

    // Act
    expect((await client.handshake()).ok).toBe(true);
    const opened = await openHostLink(client, key, toBase64Url(relayCrypto.randomBytes(16)));
    if (!opened.ok) throw new Error('the link did not open');
    const atDaemon: number[][] = [];
    const atHost: number[][] = [];
    await until(() => d.rig.rawLinks.length === 1, 'the daemon end');
    d.rig.rawLinks[0]?.link.onData(bytes => atDaemon.push([...bytes]));
    opened.link.onData(bytes => atHost.push([...bytes]));
    opened.link.write(Uint8Array.from([1, 2, 3]));
    d.rig.rawLinks[0]?.link.write(Uint8Array.from([4, 5]));
    await until(() => atDaemon.length === 1 && atHost.length === 1, 'bytes both ways');
    carrier.close(4440, 'done');
    carrier.close(4440, 'again');
    await until(() => ends.length === 1, 'the end');

    // Assert
    expect(atDaemon).toEqual([[1, 2, 3]]);
    expect(atHost).toEqual([[4, 5]]);
    expect(ends).toEqual([4440]);
  });

  test('a text message is not a session frame and is ignored', async () => {
    // Arrange
    const d = await daemon();
    const carrier = await dial(d.address, d.rig.daemonId);
    if (carrier === undefined) throw new Error('the socket did not open');
    const frames: number[] = [];
    carrier.onFrame(bytes => frames.push(bytes.length));

    // Act
    d.sockets[0]?.send('hello');
    d.sockets[0]?.send(new Uint8Array(5));
    await until(() => frames.length === 1, 'the binary frame');

    // Assert
    expect(frames).toEqual([5]);
  });

  test('a socket the daemon closes ends the carrier with its code; one with no close frame ends abnormally', async () => {
    // Arrange
    const d = await daemon();
    const closed = await dial(d.address, d.rig.daemonId);
    const cut = await dial(d.address, d.rig.daemonId);
    if (closed === undefined || cut === undefined) throw new Error('the sockets did not open');
    const ends: { code: number; reason: string }[] = [];
    closed.onEnd(end => ends.push(end));
    cut.onEnd(end => ends.push(end));

    // Act
    d.sockets[0]?.close(4440, 'the session concluded');
    d.sockets[1]?.terminate();
    await until(() => ends.length === 2, 'both ends');

    // Assert
    expect(ends.find(end => end.code === 4440)?.reason).toBe('the session concluded');
    expect(ends.find(end => end.code === 1006)).toBeDefined();
  });

  test('a port nobody listens on, and a socket that cannot be made, offer no carrier', async () => {
    // Arrange
    const d = await daemon();
    d.stop();

    // Act
    const refused = await dial(d.address, 'fy_daemon_x');
    const thrown = await dialDirect('http://127.0.0.1:1', 'fy_daemon_x', () => {
      throw new Error('not a url');
    });

    // Assert
    expect(refused).toBeUndefined();
    expect(thrown).toBeUndefined();
  });
});
