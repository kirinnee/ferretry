import { afterEach, describe, expect, test } from 'bun:test';
import type { ServerWebSocket } from 'bun';
import type { SocketAttachment, SocketHandler, ApiRequest } from '../../../../../core/kernel/contract/index.ts';
import { DirectCarrier } from '../../../daemon/lib/relay/direct.ts';
import {
  dialDirect,
  directLinkUrl,
  type DirectSocket,
} from '../../../../../core/kernel/host/link/adapters/direct-carrier.ts';
import { openHostLink } from '../../../../../core/kernel/host/link/lib/open-link.ts';
import { SessionClient, type ClientCarrier } from '../../../../../core/kernel/host/session/client/lib/client.ts';
import {
  encodeFrame,
  FRAME_KINDS,
  RELAY_PROTOCOL_ID,
  sessionIdFromBytes,
  utf8Bytes,
  toBase64Url,
} from '../../../../../core/kernel/host/session/index.ts';

import { WebCryptoSessionCrypto } from '@ferretry/kernel/session';
import { fixedClock } from '../../../../../core/kernel/testing/clock.ts';
import { createSessionLayer, signingKey } from '../../../../../core/kernel/host/session/index.ts';
import { linkEnd } from '../../../../../core/kernel/host/link/lib/daemon-end.ts';
import type { HolderId, ModeProof } from '@ferretry/kernel/contract';

const relayCrypto = new WebCryptoSessionCrypto();
async function hostKey() {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as unknown as CryptoKeyPair;
  return {
    linkId: 'host-a',
    spki: toBase64Url(new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey))),
    sign: async (message: Uint8Array) =>
      new Uint8Array(await crypto.subtle.sign('Ed25519', pair.privateKey, message as BufferSource)),
  };
}
async function makeLinkRig() {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as unknown as CryptoKeyPair;
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der))
    .match(/.{1,64}/gu)
    ?.join('\n')}\n-----END PRIVATE KEY-----`;
  const identity = await relayCrypto.importDaemonIdentity(pem);
  const clock = fixedClock();
  const keys = new Map<string, string>();
  const rawLinks: { readonly link: ReturnType<typeof linkEnd>['link'] }[] = [];
  const layer = createSessionLayer({
    crypto: relayCrypto,
    identity: { ...identity, sign: signingKey(relayCrypto, identity).sign },
    clock,
    modes: () => undefined,
    linkMode: () => ({
      principalKind: 'link',
      holder: async (proof: ModeProof) => {
        const id = (proof.body as { linkId: string }).linkId;
        const key = keys.get(id);
        return key === undefined ? undefined : { holder: id as HolderId, key };
      },
      watch: () => () => undefined,
    }),
    dispatch: async () => {
      throw new Error('a link dispatches no HTTP call');
    },
    sockets: { upgrade: async () => ({ outcome: 'unclaimed' }), reauthorize: () => true },
    links: {
      accept: async (_open, downstream) => {
        const { link, endpoint } = linkEnd(downstream);
        rawLinks.push({ link });
        return endpoint;
      },
    },
  });
  return { layer, clock, daemonId: identity.daemonId, mode: { keys }, rawLinks };
}
type LinkRig = Awaited<ReturnType<typeof makeLinkRig>>;
async function until(check: () => boolean, what: string): Promise<void> {
  for (let turn = 0; turn < 60_000; turn += 1) {
    if (check()) return;
    await new Promise(resolve => (turn % 40 === 39 ? setTimeout(resolve, 1) : setImmediate(resolve)));
  }
  throw new Error(`never arrived: ${what}`);
}

interface Daemon {
  readonly rig: LinkRig;
  readonly address: string;
  readonly sockets: ServerWebSocket<{ attach: SocketAttachment; handler?: Promise<SocketHandler> }>[];
  readonly stop: () => void;
}

const running: (() => void)[] = [];
afterEach(() => {
  for (const stop of running.splice(0)) stop();
});

/** A loopback WebSocket serving the production direct route, including ready and its assigned session id. */
async function daemon(): Promise<Daemon> {
  const rig = await makeLinkRig();
  const sockets: Daemon['sockets'] = [];
  const stopCarrier = new AbortController();
  const provider = new DirectCarrier({
    identity: { daemonId: rig.daemonId },
    clock: { now: () => rig.clock.nowMs() },
    scheduler: { after: (delay, action) => ({ cancel: rig.clock.after(delay as never, action) }) },
    randomBytes: length => relayCrypto.randomBytes(length),
    openSession: (layer, carrier, peer) => layer.open(carrier, peer),
  });
  await provider.start(rig.layer, stopCarrier.signal);
  const server = Bun.serve<{ attach: SocketAttachment; handler?: Promise<SocketHandler> }>({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async (request, bound) => {
      const call: ApiRequest = {
        method: 'GET',
        path: new URL(request.url).pathname,
        query: new Map(),
        headers: new Map(),
        clientAddress: '127.0.0.1',
        arrival: { kind: 'carried', carrier: 'direct' as never },
        text: async () => '',
      };
      const attach = await provider.route.accept({
        request: call,
        params: new Map([['daemonId', new URL(request.url).pathname.split('/')[3] ?? '']]),
      });
      return bound.upgrade(request, { data: { attach } }) ? undefined : new Response('no', { status: 400 });
    },
    websocket: {
      open: ws => {
        sockets.push(ws);
        ws.data.handler = ws.data.attach({
          send: bytes => ws.send(bytes),
          close: (code, reason) => ws.close(code, reason),
          bufferedBytes: () => 0,
        });
        void ws.data.handler.then(handler => handler.open());
      },
      message: (ws, message) => {
        void ws.data.handler?.then(handler => handler.fromClient(message));
      },
      close: (ws, code, reason) => {
        void ws.data.handler?.then(handler => handler.close({ code, reason }));
      },
    },
  });
  const stop = (): void => {
    stopCarrier.abort();
    void server.stop(true);
  };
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

/** Script the socket events to exercise carrier-control failures that a compliant production listener never emits. */
function scripted() {
  const closed: number[] = [];
  const socket: DirectSocket = {
    binaryType: '',
    onopen: null,
    onclose: null,
    onerror: null,
    onmessage: null,
    send: () => undefined,
    close: code => {
      closed.push(code ?? 0);
    },
  };
  const pending = dialDirect('http://box.example', 'daemon', () => socket);
  const sessionId = sessionIdFromBytes(new Uint8Array(16).fill(3));
  if (sessionId === null) throw new Error('id');
  const say = (payload: unknown, kind: number = FRAME_KINDS.control, sequence = 0) => {
    const bytes = encodeFrame({
      kind: kind as never,
      sessionId,
      sequence,
      payload: utf8Bytes(typeof payload === 'string' ? payload : JSON.stringify(payload)),
    });
    socket.onmessage?.({ data: bytes.buffer });
  };
  const ready = () => say({ t: 'ready', protocol: RELAY_PROTOCOL_ID, limits: {} });
  socket.onopen?.();
  return { socket, pending, ready, say, closed, sessionId };
}

describe('direct carrier control', () => {
  test('waits for ready, consumes it and hands its id to the handshake', async () => {
    // Arrange
    const subject = scripted();
    let answered = false;
    void subject.pending.then(() => {
      answered = true;
    });
    await Promise.resolve();
    expect(answered).toBe(false);
    // Act
    subject.ready();
    const carrier = await subject.pending;
    // Assert
    expect(carrier?.sessionId?.text).toBe(subject.sessionId.text);
    carrier?.send(Uint8Array.of(1));
    carrier?.close(4440, 'done');
    subject.socket.onmessage?.({ data: new ArrayBuffer(1) });
  });

  test.each(['bad json', '{}', 'null'])('refuses an unreadable control: %s', async input => {
    // Arrange + Act
    const subject = scripted();
    subject.say(input);
    // Assert
    expect(await subject.pending).toBeUndefined();
    expect(subject.closed).toEqual([4400]);
  });

  test.each([FRAME_KINDS.data, FRAME_KINDS.handshake])('refuses a frame before ready (%s)', async kind => {
    // Arrange + Act
    const subject = scripted();
    subject.say({}, kind);
    // Assert
    expect(await subject.pending).toBeUndefined();
  });

  test('a second ready ends the carrier instead of reaching the session', async () => {
    // Arrange
    const subject = scripted();
    subject.ready();
    const carrier = await subject.pending;
    const ended: number[] = [];
    const stop = carrier?.onEnd(end => ended.push(end.code));
    // Act
    subject.ready();
    stop?.();
    // Assert
    expect(ended).toEqual([4400]);
  });

  test.each(['closed', 'error'])('a %s control ends the carrier', async t => {
    // Arrange
    const subject = scripted();
    subject.ready();
    const carrier = await subject.pending;
    const ends: number[] = [];
    carrier?.onEnd(end => ends.push(end.code));
    const stop = carrier?.onFrame(() => {
      throw new Error('control leaked');
    });
    // Act
    subject.say({ t, code: 4440, reason: 'done' });
    stop?.();
    // Assert
    expect(ends).toEqual([4440]);
  });

  test('socket errors and zero close codes end unopened attempts', async () => {
    // Arrange + Act
    const first = scripted();
    first.socket.onerror?.();
    const second = scripted();
    second.socket.onclose?.({ code: 0, reason: 'gone' });
    // Assert
    expect(await first.pending).toBeUndefined();
    expect(await second.pending).toBeUndefined();
  });
});

test('carrier control can report a legal reason longer than a WebSocket close allows', async () => {
  // Arrange
  const subject = scripted();
  const reasons: (string | undefined)[] = [];
  subject.socket.close = (_code, reason) => {
    reasons.push(reason);
    if (new TextEncoder().encode(reason ?? '').length > 123) throw new Error('WebSocket close reason is too large');
  };
  subject.ready();
  const carrier = await subject.pending;
  const ended: string[] = [];
  carrier?.onEnd(end => ended.push(end.reason));
  const input = 'x'.repeat(200);
  // Act
  subject.say({ t: 'closed', code: 4440, reason: input });
  // Assert
  expect(ended).toEqual([input]);
  expect(reasons).toEqual([undefined]);
});
