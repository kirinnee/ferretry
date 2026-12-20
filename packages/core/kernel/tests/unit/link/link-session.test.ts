import { describe, expect, test } from 'bun:test';
import { milliseconds } from '@ferretry/std';
import type { ByteLink } from '../../../bus/lib/framed.ts';
import { openHostLink, type HostKeySigner, type OpenedLink } from '../../../host/link/lib/open-link.ts';
import { recordBytes, SessionClient } from '../../../host/session/client/lib/client.ts';
import {
  CREDIT_WINDOW_FRAMES,
  linkAuthMessage,
  linkRenewMessage,
  MAX_DATA_BYTES,
  SESSION_CLOSE_CODES,
  SESSION_PROTOCOL_ID,
  toBase64Url,
} from '../../../host/session/index.ts';
import { relayCrypto } from '../host-session/identities.ts';
import { cryptoBeat, type FakeConnection, hostKey, type LinkRig, makeLinkRig, until } from './rig.ts';

const appSession = (): string => toBase64Url(relayCrypto.randomBytes(16));
const bytesOf = (...values: number[]): Uint8Array => Uint8Array.from(values);

interface Session {
  readonly rig: LinkRig;
  readonly conn: FakeConnection;
  readonly client: SessionClient;
  readonly opened: OpenedLink;
  readonly key: HostKeySigner;
}

/** A handshaken client on a fresh fake connection. */
async function handshaken(rig: LinkRig): Promise<{ conn: FakeConnection; client: SessionClient }> {
  const conn = rig.connect();
  const client = new SessionClient({ crypto: relayCrypto, daemonId: rig.daemonId, carrier: conn.carrier });
  expect((await client.handshake()).ok).toBe(true);
  return { conn, client };
}

interface OpenOptions {
  readonly register?: boolean;
  readonly raw?: boolean;
  readonly signer?: (key: Awaited<ReturnType<typeof hostKey>>) => HostKeySigner;
  readonly prepare?: (rig: LinkRig) => void;
  readonly onAccept?: (link: ByteLink) => void;
}

async function open(options: OpenOptions = {}): Promise<Session> {
  const rig = await makeLinkRig({
    raw: options.raw ?? true,
    ...(options.onAccept === undefined ? {} : { onAccept: options.onAccept }),
  });
  const key = await hostKey();
  if (options.register !== false) rig.mode.keys.set(key.linkId, key.spki);
  options.prepare?.(rig);
  const { conn, client } = await handshaken(rig);
  const signer = options.signer?.(key) ?? key;
  const opened = await openHostLink(client, signer, appSession());
  return { rig, conn, client, opened, key: signer };
}

/** The host's end of an opened link, or a failure that names why it is not one. */
function hostEnd(session: Session): ByteLink {
  if (!session.opened.ok) throw new Error(`the link did not open: ${session.opened.reason}`);
  return session.opened.link;
}

/** The daemon's raw end of the first accepted link. */
function daemonEnd(session: Session): ByteLink {
  const accepted = session.rig.rawLinks[0];
  if (accepted === undefined) throw new Error('the daemon accepted no link');
  return accepted.link;
}

const collect = (link: ByteLink): number[][] => {
  const heard: number[][] = [];
  link.onData(bytes => heard.push([...bytes]));
  return heard;
};

describe('a host link session', () => {
  test('opens and carries bytes both ways, in order', async () => {
    // Arrange
    const session = await open();
    const atDaemon = collect(daemonEnd(session));
    const atHost = collect(hostEnd(session));

    // Act
    const sentUp = hostEnd(session).write(bytesOf(1, 2, 3));
    hostEnd(session).write(bytesOf(4));
    const sentDown = daemonEnd(session).write(bytesOf(9, 8));
    await until(() => atDaemon.length === 2 && atHost.length === 1, 'bytes in both directions');

    // Assert
    expect([sentUp, sentDown]).toEqual([3, 2]);
    expect(atDaemon).toEqual([[1, 2, 3], [4]]);
    expect(atHost).toEqual([[9, 8]]);
    expect(session.rig.rawLinks[0]?.open.linkId).toBe('host-a');
    expect(String(session.rig.rawLinks[0]?.open.carrier)).toBe('direct');
  });

  test('an accepted link hands its bus transport to whoever builds the bus, before anything can arrive', async () => {
    // Arrange + Act
    const session = await open({ raw: false });

    // Assert
    expect(session.opened.ok).toBe(true);
    expect(session.rig.accepted).toHaveLength(1);
    expect(session.rig.accepted[0]?.open.linkId).toBe('host-a');
    expect(session.rig.rawLinks).toHaveLength(0);
  });

  test('a daemon that writes before the link is open is told "full" and woken once it is', async () => {
    // Arrange
    const early: number[] = [];
    const woken: string[] = [];
    const session = await open({
      onAccept: link => {
        early.push(link.write(bytesOf(1)));
        link.onWritable(() => woken.push('writable'));
      },
    });

    // Act
    await until(() => woken.length === 1, 'the wake once the link opened');

    // Assert
    expect(session.opened.ok).toBe(true);
    expect(early).toEqual([0]);
  });

  test('a write takes at most one record of bytes, and none of nothing', async () => {
    // Arrange
    const session = await open();
    const big = new Uint8Array(MAX_DATA_BYTES + 5_000);

    // Act + Assert
    expect(hostEnd(session).write(big)).toBe(MAX_DATA_BYTES);
    expect(daemonEnd(session).write(big)).toBe(MAX_DATA_BYTES);
    expect(hostEnd(session).write(new Uint8Array(0))).toBe(0);
    expect(daemonEnd(session).write(new Uint8Array(0))).toBe(0);
  });

  test.each([
    ['an unknown host key', { register: false }],
    [
      'a link dispatch that is not there',
      {
        prepare: (rig: LinkRig) => {
          rig.state.links = false;
        },
      },
    ],
    [
      'a mode that is off',
      {
        prepare: (rig: LinkRig) => {
          rig.state.modeOn = false;
        },
      },
    ],
    [
      'a mode that cannot watch the holder',
      {
        prepare: (rig: LinkRig) => {
          rig.mode.unwatchable = true;
        },
      },
    ],
  ] satisfies [string, OpenOptions][])('is refused with the one refusal for %s', async (_name, options) => {
    // Act
    const session = await open(options);
    await until(() => session.conn.ended !== undefined, 'the end');

    // Assert
    expect(session.opened.ok).toBe(false);
    expect(session.rig.layer.report().lastRefusal).toContain(`session ${SESSION_CLOSE_CODES.authRejected}`);
    expect(session.rig.rawLinks).toEqual([]);
  });

  test.each([
    ['remembers revoking it', (): Promise<boolean> => Promise.resolve(true), SESSION_CLOSE_CODES.linkRevoked],
    ['does not', (): Promise<boolean> => Promise.resolve(false), SESSION_CLOSE_CODES.authRejected],
    [
      'fails to look',
      (): Promise<boolean> => Promise.reject(new Error('unreadable')),
      SESSION_CLOSE_CODES.authRejected,
    ],
  ])('an id with no key, when the mode %s, closes with its code', async (_how, wasRevoked, code) => {
    // Act
    const session = await open({
      prepare: rig => {
        rig.mode.keys.clear();
        rig.mode.wasRevoked = wasRevoked;
      },
    });
    await until(() => session.conn.ended !== undefined, 'the end');

    // Assert
    expect(session.rig.layer.report().lastRefusal).toContain(`session ${code}`);
  });

  test('a mode that is switched off says the one refusal, never revoked', async () => {
    const session = await open({
      prepare: rig => {
        rig.state.modeOn = false;
        rig.mode.wasRevoked = async () => true;
      },
    });
    await until(() => session.conn.ended !== undefined, 'the end');
    expect(session.rig.layer.report().lastRefusal).toContain(`session ${SESSION_CLOSE_CODES.authRejected}`);
  });

  test('a proof by another key is the same refusal', async () => {
    // Arrange: the daemon holds one key, the host signs with another
    const session = await open({
      signer: key => ({ linkId: key.linkId, sign: async () => new Uint8Array(64) }),
    });
    await until(() => session.conn.ended !== undefined, 'the end');

    // Assert
    expect(session.opened.ok).toBe(false);
    expect(session.rig.layer.report().lastRefusal).toContain(`session ${SESSION_CLOSE_CODES.authRejected}`);
  });

  test('a holder the dispatch declines, or whose admission throws, is refused the same way', async () => {
    for (const prepare of [
      (rig: LinkRig) => {
        rig.state.admit = false;
      },
      (rig: LinkRig) => {
        rig.state.throwOnAccept = true;
      },
    ]) {
      // Act
      const session = await open({ raw: false, prepare });
      await until(() => session.conn.ended !== undefined, 'the end');

      // Assert
      expect(session.opened.ok).toBe(false);
      expect(session.rig.layer.report().lastRefusal).toContain(`session ${SESSION_CLOSE_CODES.authRejected}`);
      expect(session.rig.accepted).toEqual([]);
    }
  });

  test.each([
    ['a text frame', { t: 'data', text: 'hi' }],
    ['a request', { t: 'req', id: 1, method: 'GET', path: '/v1/health' }],
    [
      'a second credential',
      {
        t: 'auth',
        protocol: SESSION_PROTOCOL_ID,
        deviceId: 'fy_device_id_x',
        appSession: 'a'.repeat(22),
        proof: 'p'.repeat(86),
      },
    ],
    ['bytes that are not base64url', { t: 'data', bytes: '!!!!' }],
    ['a renewal nothing asked for', { t: 'renewed', protocol: SESSION_PROTOCOL_ID, proof: 'p'.repeat(86) }],
  ])('ends the session on %s', async (_name, record) => {
    // Arrange
    const session = await open();
    const closed: string[] = [];
    daemonEnd(session).onClose(() => closed.push('closed'));

    // Act
    session.client.send(recordBytes(record));
    await until(() => closed.length === 1, 'the daemon end closing');

    // Assert
    expect(session.rig.layer.report().sessions).toBe(0);
  });

  test('a captured record delivered again ends the session', async () => {
    // Arrange
    const session = await open();
    const atDaemon = collect(daemonEnd(session));
    hostEnd(session).write(bytesOf(7));
    await until(() => atDaemon.length === 1, 'the first delivery');
    const captured = session.conn.sent.at(-1);
    if (captured === undefined) throw new Error('nothing was sent');
    const closed: string[] = [];
    daemonEnd(session).onClose(() => closed.push('closed'));

    // Act
    session.conn.replay(captured);
    await until(() => closed.length === 1, 'the end after the replay');

    // Assert
    expect(atDaemon).toEqual([[7]]);
    expect(session.rig.layer.report().lastRefusal).toContain('4420');
  });

  test('the daemon closing its end closes the host end, and the host closing its end closes the daemon end', async () => {
    // Arrange
    const first = await open();
    const hostClosed: string[] = [];
    hostEnd(first).onClose(() => hostClosed.push('closed'));

    // Act
    daemonEnd(first).close();
    await until(() => hostClosed.length === 1, 'the host end closing');

    // Arrange
    const second = await open();
    const daemonClosed: string[] = [];
    daemonEnd(second).onClose(() => daemonClosed.push('closed'));

    // Act
    hostEnd(second).close();
    await until(() => daemonClosed.length === 1, 'the daemon end closing');

    // Assert
    expect(hostClosed).toEqual(['closed']);
    expect(daemonClosed).toEqual(['closed']);
  });

  test('a dropped path closes both ends, and neither takes another byte', async () => {
    // Arrange
    const session = await open();
    const closed: string[] = [];
    hostEnd(session).onClose(() => closed.push('host'));
    daemonEnd(session).onClose(() => closed.push('daemon'));

    // Act
    session.conn.drop();
    await until(() => closed.length === 2, 'both ends closing');

    // Assert
    expect(hostEnd(session).write(bytesOf(1))).toBe(0);
    expect(daemonEnd(session).write(bytesOf(1))).toBe(0);
    let late = 0;
    hostEnd(session).onClose(() => (late += 1));
    await until(() => late === 1, 'a late listener hearing the end');
  });

  test('a stalled peer is told "full" and woken when it can take more', async () => {
    // Arrange: the host stops pulling what the daemon has sealed
    const session = await open();
    session.conn.pause = true;
    const chunk = new Uint8Array(MAX_DATA_BYTES);
    let taken = 0;
    let full = false;
    for (let write = 0; write < 40 && !full; write += 1) {
      const count = daemonEnd(session).write(chunk);
      if (count === 0) full = true;
      else taken += count;
    }
    const woken: string[] = [];
    daemonEnd(session).onWritable(() => woken.push('writable'));

    // Act
    session.conn.pause = false;
    session.conn.pull();
    await until(() => woken.length === 1, 'the writer waking');

    // Assert
    expect(full).toBe(true);
    expect(taken).toBeGreaterThan(0);
    expect(woken).toEqual(['writable']);
    expect(daemonEnd(session).write(chunk)).toBeGreaterThan(0);
  });

  test('a host that is not credited holds its own bytes, and writes again once the daemon hears it', async () => {
    // Arrange: the daemon hears nothing, so it returns no credit
    const session = await open();
    session.conn.hold = true;
    const chunk = new Uint8Array(MAX_DATA_BYTES);
    const atDaemon = collect(daemonEnd(session));
    let writes = 0;
    let full = false;
    for (; writes < 4 * CREDIT_WINDOW_FRAMES && !full; writes += 1) full = hostEnd(session).write(chunk) === 0;
    const woken: string[] = [];
    hostEnd(session).onWritable(() => woken.push('writable'));

    // Act
    session.conn.release();
    await until(() => woken.length === 1, 'the host writer waking');

    // Assert
    expect(full).toBe(true);
    await until(() => atDaemon.length === writes - 1, 'every held record arriving');
    expect(atDaemon.every(bytes => bytes.length === MAX_DATA_BYTES)).toBe(true);
  });

  test('the lease is renewed by the host key, and the link outlives the first lease', async () => {
    // Arrange
    let signatures = 0;
    const session = await open({
      signer: key => ({
        linkId: key.linkId,
        sign: async message => {
          signatures += 1;
          return await key.sign(message);
        },
      }),
    });
    const atDaemon = collect(daemonEnd(session));

    // Act: past the first lease, which would have ended the session had nothing renewed it
    await session.rig.clock.advance(milliseconds(14 * 60_000));
    await until(() => signatures >= 2, 'the host answering the renewal');
    await cryptoBeat();
    await session.rig.clock.advance(milliseconds(5 * 60_000));
    hostEnd(session).write(bytesOf(5));
    await until(() => atDaemon.length === 1, 'bytes after the first lease');

    // Assert
    expect(atDaemon).toEqual([[5]]);
    expect(session.conn.ended).toBeUndefined();
  });

  test('a host key that cannot sign the renewal ends the link', async () => {
    // Arrange
    let signatures = 0;
    const session = await open({
      signer: key => ({
        linkId: key.linkId,
        sign: async message => {
          signatures += 1;
          if (signatures > 1) throw new Error('the key store went away');
          return await key.sign(message);
        },
      }),
    });

    // Act
    await session.rig.clock.advance(milliseconds(14 * 60_000));
    await until(() => session.conn.ended !== undefined, 'the end');

    // Assert
    expect(session.conn.ended?.code).toBe(SESSION_CLOSE_CODES.authRejected);
  });

  test('a host revoked while linked is ended at once', async () => {
    // Arrange
    const session = await open();
    const closed: string[] = [];
    daemonEnd(session).onClose(() => closed.push('closed'));

    // Act
    session.rig.mode.watches[0]?.revoked();
    await until(() => closed.length === 1, 'the daemon end closing');

    // Assert
    expect(session.rig.mode.releases).toBe(1);
    expect(session.rig.layer.report().lastRefusal ?? String(SESSION_CLOSE_CODES.linkRevoked)).toContain(
      String(SESSION_CLOSE_CODES.linkRevoked),
    );
  });

  test('the sealed renewal and lease labels are the link modes own', () => {
    // Arrange
    const transcript = new Uint8Array(32).fill(7);

    // Act
    const proofs = [linkAuth(transcript), linkRenew(transcript)];

    // Assert
    expect(new Set(proofs.map(proof => toBase64Url(proof))).size).toBe(2);
  });
});

const linkAuth = (transcript: Uint8Array): Uint8Array => linkAuthMessage(transcript, 'host-a', 'x');
const linkRenew = (transcript: Uint8Array): Uint8Array => linkRenewMessage(transcript, 'x');
