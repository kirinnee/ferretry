import { describe, expect, test } from 'bun:test';
import { milliseconds } from '@ferretry/std';
import {
  dialDirect,
  dialRendezvous,
  directLinkUrl,
  type DirectSocket,
} from '../../../host/link/adapters/direct-carrier.ts';
import type { CarrierEnd } from '../../../host/session/client/lib/client.ts';
import { HostLink, LINK_ATTEMPT_DEADLINE_MS } from '../../../host/link/lib/host-link.ts';
import { fixedClock } from '../../../testing/clock.ts';
import { until } from '../../unit/link/rig.ts';
import { relayCrypto } from '../../unit/host-session/identities.ts';
import {
  encodeFrame,
  FRAME_KINDS,
  RELAY_PROTOCOL_ID,
  SESSION_CLOSE_CODES,
  sessionIdFromBytes,
  utf8Bytes,
} from '../../../host/session/index.ts';

class Socket implements DirectSocket {
  binaryType = '';
  onopen: (() => void) | null = null;
  onclose: DirectSocket['onclose'] = null;
  onerror: (() => void) | null = null;
  onmessage: DirectSocket['onmessage'] = null;
  readonly sent: (Uint8Array | string)[] = [];
  readonly closed: { code: number | undefined; reason: string | undefined }[] = [];
  send(bytes: Uint8Array | string): void {
    this.sent.push(bytes);
  }
  close(code?: number, reason?: string): void {
    this.closed.push({ code, reason });
  }
  say(data: unknown): void {
    this.onmessage?.({ data });
  }
}
const id = sessionIdFromBytes(new Uint8Array(16).fill(1));
if (id === null) throw new Error('invalid test session');
const sessionId = id;
const control = (body: unknown, sequence = 0): ArrayBuffer =>
  encodeFrame({
    kind: FRAME_KINDS.control,
    sessionId,
    sequence,
    payload: utf8Bytes(JSON.stringify(body)),
  }).buffer as ArrayBuffer;
const ready = (): ArrayBuffer => control({ t: 'ready', protocol: RELAY_PROTOCOL_ID, limits: {} });
const start = (signal?: AbortSignal) => {
  const socket = new Socket();
  const pending = dialDirect('http://daemon.test', 'daemon', () => socket, signal);
  return { socket, pending };
};

describe('the direct link carrier', () => {
  test.each(['stop', 'timeout'])('a real direct socket awaiting ready closes on %s', async action => {
    // Arrange: the real loopback WebSocket opens but never sends ready.
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (request, bound) =>
        bound.upgrade(request) ? undefined : new Response('upgrade required', { status: 400 }),
      websocket: { message: () => {} },
    });
    const clock = fixedClock();
    let socket: WebSocket | undefined;
    const subject = new HostLink({
      clock,
      crypto: relayCrypto,
      daemonId: 'daemon',
      signer: { linkId: 'host', sign: async () => new Uint8Array(64) },
      dials: [
        {
          carrier: 'direct',
          dial: signal =>
            dialDirect(
              'http://127.0.0.1:' + server.port,
              'daemon',
              url => {
                socket = new WebSocket(url);
                return socket as unknown as DirectSocket;
              },
              signal,
            ),
        },
      ],
      onConnected: () => {
        throw new Error('a cancelled socket connected');
      },
    });
    try {
      subject.start();
      await until(() => socket?.readyState === WebSocket.OPEN, 'the direct socket awaiting ready');
      // Act
      if (action === 'stop') subject.stop();
      else await clock.advance(milliseconds(LINK_ATTEMPT_DEADLINE_MS));
      // Assert
      expect(socket?.readyState).not.toBe(WebSocket.OPEN);
      expect(subject.state.state).not.toBe('linked');
    } finally {
      subject.stop();
      server.stop(true);
    }
  });

  test.each(['stop', 'timeout'])('HostLink %s cancels its socket before ready', async action => {
    // Arrange
    const clock = fixedClock();
    const socket = new Socket();
    const subject = new HostLink({
      clock,
      crypto: relayCrypto,
      daemonId: 'daemon',
      signer: { linkId: 'host', sign: async () => new Uint8Array(64) },
      dials: [{ carrier: 'direct', dial: signal => dialDirect('http://daemon.test', 'daemon', () => socket, signal) }],
      onConnected: () => {
        throw new Error('a cancelled socket connected');
      },
    });
    subject.start();
    socket.onopen?.();
    // Act
    if (action === 'stop') subject.stop();
    else await clock.advance(milliseconds(LINK_ATTEMPT_DEADLINE_MS));
    // Assert
    expect(socket.closed).toHaveLength(1);
    expect(socket.closed[0]?.code).toBe(
      action === 'stop' ? SESSION_CLOSE_CODES.protocolError : SESSION_CLOSE_CODES.heartbeatTimeout,
    );
    socket.say(ready());
    expect(subject.state.state).not.toBe('linked');
    subject.stop();
    expect(socket.closed).toHaveLength(1);
  });

  test('an already cancelled dial creates no socket', async () => {
    // Arrange
    const controller = new AbortController();
    controller.abort();
    let opens = 0;
    // Act
    const actual = await dialDirect(
      'http://daemon.test',
      'daemon',
      () => {
        opens += 1;
        return new Socket();
      },
      controller.signal,
    );
    // Assert
    expect(actual).toBeUndefined();
    expect(opens).toBe(0);
  });

  test('cancellation during socket creation still closes before ready', async () => {
    // Arrange
    const controller = new AbortController();
    const socket = new Socket();
    // Act
    const actual = await dialDirect(
      'http://daemon.test',
      'daemon',
      () => {
        controller.abort();
        return socket;
      },
      controller.signal,
    );
    // Assert
    expect(actual).toBeUndefined();
    expect(socket.closed).toHaveLength(1);
  });

  test('an abort without a carrier reason settles a pending socket once', async () => {
    // Arrange
    const controller = new AbortController();
    const { socket, pending } = start(controller.signal);
    // Act
    controller.abort();
    socket.onclose?.({ code: 1006, reason: 'gone' });
    // Assert
    expect(await pending).toBeUndefined();
    expect(socket.closed).toHaveLength(1);
  });

  test('the ready assigns the session and carries binary frames in both directions', async () => {
    // Arrange
    const { socket, pending } = start();
    socket.onopen?.();
    socket.say('text is not a binary frame');
    socket.say(ready());
    const subject = await pending;
    if (subject === undefined) throw new Error('not opened');
    const heard: Uint8Array[] = [];
    const ended: unknown[] = [];
    const stopFrames = subject.onFrame(bytes => heard.push(bytes));
    const stopEnds = subject.onEnd(end => ended.push(end));
    const input = Uint8Array.of(1, 2, 3);
    // Act
    subject.send(input);
    socket.say(input.buffer);
    stopFrames();
    stopEnds();
    socket.say(input.buffer);
    subject.close(4440, 'done');
    socket.say(input.buffer);
    // Assert
    expect(socket.binaryType).toBe('arraybuffer');
    expect(subject.sessionId?.text).toBe(sessionId.text);
    expect(socket.sent).toEqual([input]);
    expect(heard).toEqual([input]);
    expect(ended).toEqual([]);
    expect(socket.closed).toEqual([{ code: 4440, reason: 'done' }]);
  });

  test('cancellation after ready belongs to the carrier owner', async () => {
    // Arrange
    const controller = new AbortController();
    const { socket, pending } = start(controller.signal);
    socket.say(ready());
    const subject = await pending;
    // Act
    controller.abort();
    // Assert
    expect(subject).toBeDefined();
    expect(socket.closed).toEqual([]);
    subject?.close(4440, 'done');
  });

  test.each([0, 1006, 4440])('socket close %s ends with its code and reason', async code => {
    // Arrange
    const { socket, pending } = start();
    socket.say(ready());
    const subject = await pending;
    const heard: unknown[] = [];
    subject?.onEnd(end => heard.push(end));
    // Act
    socket.onclose?.({ code, reason: 'gone' });
    socket.onerror?.();
    // Assert
    expect(heard).toEqual([{ code: code === 0 ? 1006 : code, reason: 'gone' }]);
  });

  test.each(['close', 'error'])('%s before ready settles the dial', async action => {
    // Arrange
    const { socket, pending } = start();
    // Act
    if (action === 'close') socket.onclose?.({ code: 1006, reason: 'gone' });
    else socket.onerror?.();
    // Assert
    expect(await pending).toBeUndefined();
  });

  test('a constructor failure tries the next carrier', async () => {
    // Arrange + Act
    const actual = await dialDirect('http://daemon.test', 'daemon', () => {
      throw new Error('no route');
    });
    // Assert
    expect(actual).toBeUndefined();
  });

  test.each(['closed', 'error'])('the carrier control %s ends a ready session', async t => {
    // Arrange
    const { socket, pending } = start();
    socket.say(ready());
    const subject = await pending;
    const ended: unknown[] = [];
    subject?.onEnd(end => ended.push(end));
    // Act
    socket.say(control({ t, code: 4440, reason: 'done' }));
    // Assert
    expect(ended).toEqual([{ code: 4440, reason: 'done' }]);
    expect(socket.closed).toEqual([{ code: 4440, reason: undefined }]);
  });

  test.each([
    { t: 'ready', protocol: 'wrong', limits: {} },
    { t: 'unknown' },
    { t: 'error', code: 1, reason: 'wrong' },
  ])('an invalid carrier control is refused (%j)', async input => {
    // Arrange
    const { socket, pending } = start();
    // Act
    socket.say(control(input));
    // Assert
    expect(await pending).toBeUndefined();
    expect(socket.closed[0]?.code).toBe(SESSION_CLOSE_CODES.protocolError);
  });

  test.each(['json', 'sequence', 'unassigned'])('refuses %s before a session is assigned', async input => {
    // Arrange
    const { socket, pending } = start();
    // Act
    if (input === 'json')
      socket.say(encodeFrame({ kind: FRAME_KINDS.control, sessionId, sequence: 0, payload: utf8Bytes('{') }).buffer);
    else if (input === 'sequence') socket.say(control({ t: 'ready', protocol: RELAY_PROTOCOL_ID, limits: {} }, 1));
    else socket.say(Uint8Array.of(1).buffer);
    // Assert
    expect(await pending).toBeUndefined();
    expect(socket.closed[0]?.code).toBe(SESSION_CLOSE_CODES.protocolError);
  });

  test('a duplicate ready ends an opened carrier', async () => {
    // Arrange
    const { socket, pending } = start();
    socket.say(ready());
    await pending;
    // Act
    socket.say(ready());
    // Assert
    expect(socket.closed[0]?.code).toBe(SESSION_CLOSE_CODES.protocolError);
  });

  test('direct URLs preserve secure origins and encode the daemon id', () => {
    // Arrange + Act + Assert
    expect(directLinkUrl('https://daemon.test/base', 'a/b')).toBe('wss://daemon.test/v1/rendezvous/a%2Fb/client');
    expect(directLinkUrl('http://daemon.test/base', 'daemon')).toBe('ws://daemon.test/v1/rendezvous/daemon/client');
  });
});

describe('the same socket at a rendezvous', () => {
  /** A dial whose keepalive timer the test fires by hand. */
  const relayed = () => {
    const socket = new Socket();
    const timers: { run: () => void; cancelled: boolean }[] = [];
    const ends: CarrierEnd[] = [];
    const opened: string[] = [];
    const pending = dialRendezvous(
      'wss://relay.test',
      'daemon',
      url => {
        opened.push(url);
        return socket;
      },
      {
        ended: end => ends.push(end),
        keepalive: {
          pingMs: 15_000,
          after: (_delay, run) => {
            const timer = { run, cancelled: false };
            timers.push(timer);
            return () => {
              timer.cancelled = true;
            };
          },
        },
      },
    );
    return { socket, pending, timers, ends, opened };
  };

  test('a wss rendezvous is dialled as wss, never downgraded', async () => {
    const { opened, socket, pending } = relayed();
    socket.say(ready());
    await pending;
    expect(opened).toEqual(['wss://relay.test/v1/rendezvous/daemon/client']);
    expect(directLinkUrl('ws://127.0.0.1:1', 'daemon')).toBe('ws://127.0.0.1:1/v1/rendezvous/daemon/client');
  });

  test('pings while anything comes back, a fy-pong included', async () => {
    // Arrange
    const { socket, pending, timers } = relayed();
    socket.say(ready());
    await pending;

    // Act
    timers[0]?.run();
    socket.say('fy-pong');
    timers[1]?.run();

    // Assert
    expect(socket.sent).toEqual(['fy-ping', 'fy-ping']);
    expect(socket.closed).toEqual([]);
  });

  test('drops a socket that said nothing since the last ping, and stops the beat', async () => {
    // Arrange
    const { socket, pending, timers, ends } = relayed();
    socket.say(ready());
    const carrier = await pending;
    const heard: CarrierEnd[] = [];
    carrier?.onEnd(end => heard.push(end));

    // Act
    timers[0]?.run();
    timers[1]?.run();

    // Assert
    const dead = { code: SESSION_CLOSE_CODES.heartbeatTimeout, reason: 'the relay stopped answering' };
    expect(heard).toEqual([dead]);
    expect(ends).toEqual([dead]);
    expect(socket.closed[0]?.code).toBe(SESSION_CLOSE_CODES.heartbeatTimeout);
    expect(timers.every((timer, index) => timer.cancelled || index < 2)).toBe(true);
  });

  test('says what a rendezvous refused it with before it ever opened', async () => {
    const { socket, pending, ends, timers } = relayed();
    socket.say(
      control({ t: 'error', code: SESSION_CLOSE_CODES.daemonAbsent, reason: 'no daemon holds this rendezvous' }),
    );
    expect(await pending).toBeUndefined();
    expect(ends).toEqual([{ code: SESSION_CLOSE_CODES.daemonAbsent, reason: 'no daemon holds this rendezvous' }]);
    expect(timers).toEqual([]);
  });
});
