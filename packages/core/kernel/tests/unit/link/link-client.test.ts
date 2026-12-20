import { describe, expect, test } from 'bun:test';
import {
  type CarrierEnd,
  type ClientCarrier,
  recordBytes,
  SessionClient,
} from '../../../host/session/client/lib/client.ts';
import {
  decodeFrame,
  encodeCreditPayload,
  encodeFrame,
  FRAME_KINDS,
  MAX_PLAINTEXT_BYTES,
  type SessionCrypto,
  SESSION_CLOSE_CODES,
  SESSION_PROTOCOL_ID,
  type SessionFrame,
  sessionIdFromBytes,
  toBase64Url,
} from '../../../host/session/index.ts';
import { relayCrypto, stubbedCrypto } from '../host-session/identities.ts';
import { type FakeConnection, hostKey, makeLinkRig, until } from './rig.ts';
import { openHostLink } from '../../../host/link/lib/open-link.ts';

/** A carrier whose far end is the test: it sees what the client sends and says whatever it likes back. */
class ScriptedCarrier implements ClientCarrier {
  readonly sent: Uint8Array[] = [];
  closedWith: CarrierEnd | undefined;
  private readonly frames = new Set<(bytes: Uint8Array) => void>();
  private readonly ends = new Set<(end: CarrierEnd) => void>();
  send(bytes: Uint8Array): void {
    this.sent.push(bytes);
  }
  onFrame(listener: (bytes: Uint8Array) => void): () => void {
    this.frames.add(listener);
    return () => this.frames.delete(listener);
  }
  onEnd(listener: (end: CarrierEnd) => void): () => void {
    this.ends.add(listener);
    return () => this.ends.delete(listener);
  }
  close(code: number, reason: string): void {
    this.closedWith = { code, reason };
  }
  say(bytes: Uint8Array): void {
    for (const listener of [...this.frames]) listener(bytes);
  }
  end(code = 1006, reason = 'gone'): void {
    for (const listener of [...this.ends]) listener({ code, reason });
  }
  /** The session id the client chose, read off its hello. */
  sessionFrame(): SessionFrame {
    const first = this.sent[0];
    const decoded = first === undefined ? undefined : decodeFrame(first);
    if (decoded === undefined || !decoded.ok) throw new Error('the client sent no hello');
    return decoded.frame;
  }
}

const otherSession = (): SessionFrame['sessionId'] => {
  const id = sessionIdFromBytes(new Uint8Array(16).fill(9));
  if (id === null) throw new Error('a sixteen byte id');
  return id;
};
const DAEMON_ID = `fy_daemon_${'A'.repeat(43)}`;
const clientOn = (carrier: ScriptedCarrier, crypto: SessionCrypto = relayCrypto): SessionClient =>
  new SessionClient({ crypto, daemonId: DAEMON_ID, carrier });
const frameOf = (carrier: ScriptedCarrier, kind: number, payload: Uint8Array, sequence = 0): Uint8Array =>
  encodeFrame({ kind: kind as SessionFrame['kind'], sessionId: carrier.sessionFrame().sessionId, sequence, payload });
const enc = (text: string): Uint8Array => new TextEncoder().encode(text);

const waitFor = async (carrier: ScriptedCarrier): Promise<void> => until(() => carrier.sent.length > 0, 'the hello');

describe('the session client, handshake', () => {
  test('refuses data while handshake keys are still pending', async () => {
    // Arrange
    const carrier = new ScriptedCarrier();
    const subject = clientOn(carrier);
    const pending = subject.handshake();
    await waitFor(carrier);
    const input = frameOf(carrier, FRAME_KINDS.data, new Uint8Array(20), 1);
    // Act
    carrier.say(input);
    const actual = await pending;
    // Assert
    expect(actual.ok).toBe(false);
    expect(carrier.closedWith?.code).toBe(SESSION_CLOSE_CODES.protocolError);
  });

  test('a crypto port that gives no session id has no session to open', async () => {
    // Arrange
    const carrier = new ScriptedCarrier();
    const client = clientOn(carrier, stubbedCrypto({ randomBytes: () => new Uint8Array(3) }));

    // Act
    const outcome = await client.handshake();

    // Assert
    expect(outcome).toEqual({ ok: false, reason: 'the crypto port gave no session id' });
  });

  test('a carrier that ends before the daemon answers is said so', async () => {
    // Arrange
    const carrier = new ScriptedCarrier();
    const client = clientOn(carrier);

    // Act
    const pending = client.handshake();
    await waitFor(carrier);
    carrier.end();

    // Assert
    expect(await pending).toEqual({ ok: false, reason: 'the connection ended before the daemon answered' });
  });

  test('an answer that is not a hello ends the session', async () => {
    // Arrange
    const carrier = new ScriptedCarrier();
    const client = clientOn(carrier);
    const pending = client.handshake();
    await waitFor(carrier);

    // Act
    carrier.say(frameOf(carrier, FRAME_KINDS.handshake, enc('{"hello":"no"}')));
    const outcome = await pending;

    // Assert
    expect(outcome.ok).toBe(false);
    expect(carrier.closedWith?.code).toBe(SESSION_CLOSE_CODES.protocolError);
  });

  test('a hello from a key that is not the pinned daemon is refused before any key is derived', async () => {
    // Arrange
    const carrier = new ScriptedCarrier();
    const client = clientOn(carrier);
    const pending = client.handshake();
    await waitFor(carrier);
    const hello = {
      t: 'hs2',
      protocol: SESSION_PROTOCOL_ID,
      epk: 'A'.repeat(43),
      nonce: 'A'.repeat(43),
      spki: 'A'.repeat(59),
      sig: 'A'.repeat(86),
    };

    // Act
    carrier.say(frameOf(carrier, FRAME_KINDS.handshake, enc(JSON.stringify(hello))));
    const outcome = await pending;

    // Assert
    expect(outcome.ok).toBe(false);
    expect(client.transcript).toBeUndefined();
  });

  test('nothing is sent before the session is keyed', async () => {
    // Arrange
    const client = clientOn(new ScriptedCarrier());

    // Act + Assert
    expect(client.send(new Uint8Array(1))).toBe(false);
  });
});

describe('the session client, frames', () => {
  const keyed = async (): Promise<{ conn: FakeConnection; client: SessionClient; ends: CarrierEnd[] }> => {
    const rig = await makeLinkRig({ raw: true });
    const conn = rig.connect();
    const client = new SessionClient({ crypto: relayCrypto, daemonId: rig.daemonId, carrier: conn.carrier });
    const ends: CarrierEnd[] = [];
    client.onEnd(end => ends.push(end));
    expect((await client.handshake()).ok).toBe(true);
    return { conn, client, ends };
  };
  const headerOf = (conn: FakeConnection): Pick<SessionFrame, 'sessionId'> => {
    const hello = conn.sent[0];
    const decoded = hello === undefined ? undefined : decodeFrame(hello);
    if (decoded === undefined || !decoded.ok) throw new Error('no hello');
    return { sessionId: decoded.frame.sessionId };
  };

  test.each([
    ['bytes that are not a frame', () => new Uint8Array(3), SESSION_CLOSE_CODES.protocolError],
    [
      'a frame of another session',
      () =>
        encodeFrame({
          kind: FRAME_KINDS.data,
          sessionId: otherSession(),
          sequence: 1,
          payload: new Uint8Array(20),
        }),
      SESSION_CLOSE_CODES.protocolError,
    ],
  ])('ends on %s', async (_name, make, code) => {
    // Arrange
    const { conn, ends } = await keyed();

    // Act
    conn.inject(make());
    await until(() => ends.length === 1, 'the end');

    // Assert
    expect(ends[0]?.code).toBe(code);
  });

  test.each([
    ['a handshake out of turn', FRAME_KINDS.handshake, enc('{}'), SESSION_CLOSE_CODES.protocolError],
    ['a control frame', FRAME_KINDS.control, enc('{}'), SESSION_CLOSE_CODES.protocolError],
    ['a credit grant that is not four bytes', FRAME_KINDS.credit, new Uint8Array(3), SESSION_CLOSE_CODES.flowViolation],
    ['a credit grant of nothing', FRAME_KINDS.credit, encodeCreditPayload(0), SESSION_CLOSE_CODES.flowViolation],
    [
      'a record that fails authentication',
      FRAME_KINDS.data,
      new Uint8Array(40).fill(3),
      SESSION_CLOSE_CODES.frameForged,
    ],
  ])('ends on %s', async (_name, kind, payload, code) => {
    // Arrange
    const { conn, ends } = await keyed();

    // Act
    conn.inject(
      encodeFrame({
        kind: kind as SessionFrame['kind'],
        ...headerOf(conn),
        sequence: kind === FRAME_KINDS.handshake ? 0 : 1,
        payload,
      }),
    );
    await until(() => ends.length === 1, 'the end');

    // Assert
    expect(ends[0]?.code).toBe(code);
  });

  test('a credit grant for frames already sent is no flow violation', async () => {
    // Arrange
    const { conn, client, ends } = await keyed();
    client.send(new TextEncoder().encode('{"t":"x"}'));

    // Act
    conn.inject(
      encodeFrame({
        kind: FRAME_KINDS.credit,
        ...headerOf(conn),
        sequence: 0,
        payload: encodeCreditPayload(1),
      }),
    );
    await new Promise(resolve => setTimeout(resolve, 20));

    // Assert
    expect(ends.some(end => end.code === SESSION_CLOSE_CODES.flowViolation)).toBe(false);
  });

  test('a listener that throws ends the session instead of stalling it', async () => {
    // Arrange
    const { conn, client, ends } = await keyed();
    client.onRecord(() => {
      throw new Error('a listener broke');
    });
    const hostKeyPair = await hostKey();

    // Act: the daemon refuses an unknown key with a sealed end, which reaches the throwing listener first
    client.send(
      recordBytes({
        t: 'link',
        protocol: SESSION_PROTOCOL_ID,
        linkId: hostKeyPair.linkId,
        appSession: toBase64Url(relayCrypto.randomBytes(16)),
        proof: 'p'.repeat(86),
      }),
    );
    await until(() => ends.length > 0, 'the end');

    // Assert
    expect(conn.ended).toBeDefined();
  });

  test('a record too big for one frame ends the session, and nothing can be sent after it', async () => {
    // Arrange
    const { client, ends } = await keyed();

    // Act
    client.send(new Uint8Array(MAX_PLAINTEXT_BYTES + 1));
    await until(() => ends.length === 1, 'the end');

    // Assert
    expect(ends[0]?.code).toBe(SESSION_CLOSE_CODES.frameTooLarge);
    expect(client.send(new Uint8Array(1))).toBe(false);
    expect(client.buffered()).toBe(0);
  });

  test('closing ends the session once, whoever asks next', async () => {
    // Arrange
    const { conn, client, ends } = await keyed();

    // Act
    client.close(4440, 'done');
    client.close(4440, 'again');

    // Assert
    expect(ends).toEqual([{ code: 4440, reason: 'done' }]);
    expect(conn.ended?.code).toBe(4440);
  });

  test('the client returns credit as it consumes, so a long reply never stalls', async () => {
    // Arrange: a link opened on a real daemon, which writes a long reply
    const rig = await makeLinkRig({ raw: true });
    const key = await hostKey();
    rig.mode.keys.set(key.linkId, key.spki);
    const conn = rig.connect();
    const client = new SessionClient({ crypto: relayCrypto, daemonId: rig.daemonId, carrier: conn.carrier });
    await client.handshake();
    const opened = await openHostLink(client, key, toBase64Url(relayCrypto.randomBytes(16)));
    if (!opened.ok) throw new Error('the link did not open');
    let heard = 0;
    opened.link.onData(() => (heard += 1));
    const daemon = rig.rawLinks[0]?.link;
    if (daemon === undefined) throw new Error('no daemon end');

    // Act
    const total = 5 * 32;
    for (let sent = 0; sent < total; ) {
      if (daemon.write(new Uint8Array(10)) > 0) sent += 1;
      else await until(() => conn.received.length > 0, 'room');
    }
    await until(() => heard === total, 'every record');

    // Assert
    const credits = conn.sent.filter(bytes => {
      const decoded = decodeFrame(bytes);
      return decoded.ok && decoded.frame.kind === FRAME_KINDS.credit;
    });
    expect(credits.length).toBeGreaterThan(0);
  });

  test('a record that arrived before the close is read before the end is told', async () => {
    // Arrange: a daemon that says its last word and closes in the same turn
    const rig = await makeLinkRig({ raw: true });
    const key = await hostKey();
    rig.mode.keys.set(key.linkId, key.spki);
    const conn = rig.connect();
    let closing = false;
    const client = new SessionClient({
      crypto: relayCrypto,
      daemonId: rig.daemonId,
      carrier: {
        ...conn.carrier,
        onFrame: listener =>
          conn.carrier.onFrame(bytes => {
            listener(bytes);
            if (closing) conn.drop();
          }),
      },
    });
    await client.handshake();
    const opened = await openHostLink(client, key, toBase64Url(relayCrypto.randomBytes(16)));
    if (!opened.ok) throw new Error('the link did not open');
    const told: string[] = [];
    client.onRecord(() => told.push('record'));
    client.onEnd(() => told.push('end'));

    // Act
    closing = true;
    rig.rawLinks[0]?.link.write(new Uint8Array(10));
    await until(() => told.includes('end'), 'the end');

    // Assert
    expect(told).toEqual(['record', 'end']);
  });

  test('a listener that was taken back hears no end and no drain', async () => {
    // Arrange
    const { conn, client } = await keyed();
    const told: string[] = [];
    client.onEnd(() => told.push('end'))();
    client.onDrained(() => told.push('drain'))();
    client.onRecord(() => told.push('record'))();

    // Act
    client.send(enc('{"t":"x"}'));
    await until(() => client.buffered() === 0, 'the record leaving');
    client.close(4440, 'done');
    await until(() => conn.ended !== undefined, 'the close');

    // Assert
    expect(told).toEqual([]);
  });

  test('a record listener that throws ends the session', async () => {
    // Arrange
    const rig = await makeLinkRig({ raw: true });
    const key = await hostKey();
    rig.mode.keys.set(key.linkId, key.spki);
    const conn = rig.connect();
    const client = new SessionClient({ crypto: relayCrypto, daemonId: rig.daemonId, carrier: conn.carrier });
    await client.handshake();
    const opened = await openHostLink(client, key, toBase64Url(relayCrypto.randomBytes(16)));
    if (!opened.ok) throw new Error('the link did not open');
    const ends: CarrierEnd[] = [];
    client.onEnd(end => ends.push(end));
    client.onRecord(() => {
      throw new Error('a listener bug');
    });

    // Act
    rig.rawLinks[0]?.link.write(new Uint8Array(10));
    await until(() => ends.length === 1, 'the session ending');

    // Assert
    expect(ends[0]?.code).toBe(SESSION_CLOSE_CODES.relayInternal);
  });

  test('an end listener that throws is its own failure when the carrier drops', async () => {
    // Arrange
    const { conn, client, ends } = await keyed();
    client.onEnd(() => {
      throw new Error('an end listener bug');
    });

    // Act
    conn.drop();
    await until(() => ends.length === 1, 'the end');
    await new Promise(resolve => setTimeout(resolve, 0));

    // Assert
    expect(client.send(enc('x'))).toBe(false);
  });
});
