import { createLinkDispatch } from '../../../host/link/lib/daemon-end.ts';
import { SessionHostLink } from '../../../host/session/host-link.ts';
import type { LinkEndpoint, LinkOpen } from '../../../contract/session.ts';
import { describe, expect, test } from 'bun:test';
import { milliseconds } from '@ferretry/std';
import { FramedTransport, type ByteLink } from '../../../bus/lib/framed.ts';
import { openHostLink } from '../../../host/link/lib/open-link.ts';
import { SessionClient } from '../../../host/session/client/lib/client.ts';
import {
  AEAD_TAG_BYTES,
  CREDIT_WINDOW_FRAMES,
  decodeFrame,
  encodeCreditPayload,
  FRAME_HEADER_BYTES,
  SESSION_CLOSE_CODES,
  encodeDaemonRecord,
  encodeFrame,
  sealRecord,
  FRAME_KINDS,
  MAX_DATA_BYTES,
  type SessionCrypto,
  SESSION_PROTOCOL_ID,
  toBase64Url,
} from '../../../host/session/index.ts';
import { LINK_MAX_BUFFERED_BYTES } from '../../../host/session/limits.ts';
import { relayCrypto, stubbedCrypto } from '../host-session/identities.ts';
import { hostKey, makeLinkRig, until } from './rig.ts';

async function open(
  prepare?: (rig: Awaited<ReturnType<typeof makeLinkRig>>) => void,
  crypto: SessionCrypto = relayCrypto,
) {
  const rig = await makeLinkRig({ raw: true });
  const key = await hostKey();
  rig.mode.keys.set(key.linkId, key.spki);
  prepare?.(rig);
  const conn = rig.connect();
  const client = new SessionClient({ crypto, daemonId: rig.daemonId, carrier: conn.carrier });
  expect((await client.handshake()).ok).toBe(true);
  const opened = await openHostLink(client, key, toBase64Url(relayCrypto.randomBytes(16)));
  const link = rig.rawLinks[0]?.link;
  return { rig, conn, client, opened, link };
}

function requireLink(link: ByteLink | undefined): ByteLink {
  if (link === undefined) throw new Error('no accepted link');
  return link;
}

describe('host link safety regressions', () => {
  test('hop credits cannot accumulate behind a pending record open', async () => {
    // Arrange
    let block = false;
    let release = () => {};
    let opening = false;
    let decrypted = false;
    const crypto = stubbedCrypto({
      open: async (...args) => {
        const held = block;
        if (held) {
          opening = true;
          await new Promise<void>(resolve => {
            release = resolve;
          });
        }
        try {
          return await relayCrypto.open(...args);
        } finally {
          if (held) decrypted = true;
        }
      },
    });
    const session = await open(undefined, crypto);
    block = true;
    requireLink(session.link).write(Uint8Array.of(7));
    await until(() => opening, 'the held record open');
    const bytes = session.conn.received.at(-1);
    const decoded = bytes === undefined ? undefined : decodeFrame(bytes);
    if (decoded === undefined || !decoded.ok) throw new Error('no held frame');
    const input = encodeFrame({
      kind: FRAME_KINDS.credit,
      sessionId: decoded.frame.sessionId,
      sequence: 0,
      payload: encodeCreditPayload(1),
    });
    try {
      // Act: grants beyond the sent frames are rejected before waiting for the held decrypt.
      for (let i = 0; i < CREDIT_WINDOW_FRAMES; i += 1) session.conn.inject(input);
      // Assert
      expect(session.conn.ended?.code).toBe(SESSION_CLOSE_CODES.flowViolation);
    } finally {
      block = false;
      release();
      await until(() => decrypted, 'the pending decrypt finishing');
      await session.rig.layer.close();
    }
  });

  test('revocation during asynchronous admission never attaches a bus', async () => {
    // Arrange
    let resolveAdmission = (_accepted: boolean) => {};
    let admitting = false;
    const attached: unknown[] = [];
    const dispatch = createLinkDispatch({
      admit: () =>
        new Promise<boolean>(resolve => {
          admitting = true;
          resolveAdmission = resolve;
        }),
      attach: accepted => attached.push(accepted),
    });
    const rig = await makeLinkRig({ dispatch });
    const key = await hostKey();
    rig.mode.keys.set(key.linkId, key.spki);
    const conn = rig.connect();
    const client = new SessionClient({ crypto: relayCrypto, daemonId: rig.daemonId, carrier: conn.carrier });
    await client.handshake();
    const pending = openHostLink(client, key, toBase64Url(new Uint8Array(16)));
    await until(() => admitting, 'pending admission');
    // Act
    rig.mode.watches[0]?.revoked();
    await until(() => conn.ended !== undefined, 'revoked session closing');
    resolveAdmission(true);
    await pending;
    await Promise.resolve();
    // Assert
    expect(attached).toEqual([]);
    expect(rig.layer.report().sessions).toBe(0);
    await rig.layer.close();
  });

  test('an inbound burst past available credit closes before decrypting queued records', async () => {
    // Arrange
    let block = false;
    let release = () => {};
    let opening = false;
    let decrypted = false;
    let receiveKey: Uint8Array | undefined;
    const crypto = stubbedCrypto({
      open: async (...args) => {
        const held = block;
        if (held) {
          receiveKey = args[0];
          opening = true;
          await new Promise<void>(resolve => {
            release = resolve;
          });
        }
        try {
          return await relayCrypto.open(...args);
        } finally {
          if (held) decrypted = true;
        }
      },
    });
    const session = await open(undefined, crypto);
    block = true;
    requireLink(session.link).write(Uint8Array.of(7));
    await until(() => opening, 'held record open');
    const frame = session.conn.received.at(-1);
    const decoded = frame === undefined ? undefined : decodeFrame(frame);
    if (decoded === undefined || !decoded.ok || receiveKey === undefined) throw new Error('no held record');
    let channel = {
      sessionId: decoded.frame.sessionId,
      sendKey: receiveKey,
      receiveKey,
      sendSequence: decoded.frame.sequence + 1,
      receiveSequence: 0,
    };
    const frames: Uint8Array[] = [];
    // Produce valid, consecutive sealed records while the first open is held; this daemon deliberately ignores credit.
    for (let i = 0; i < CREDIT_WINDOW_FRAMES - 2; i += 1) {
      const sealed = await sealRecord(relayCrypto, channel, encodeDaemonRecord({ t: 'data', bytes: 'Bw' }));
      if (!sealed.ok) throw new Error('could not seal an overrun record');
      channel = sealed.state;
      frames.push(encodeFrame(sealed.frame));
    }
    try {
      // Act: the first handshake, link-opened and held data record also used credit that has not been returned.
      for (const bytes of frames.slice(0, -1)) session.conn.inject(bytes);
      expect(session.conn.ended).toBeUndefined();
      session.conn.inject(frames.at(-1)!);
      // Assert
      expect(session.conn.ended?.code).toBe(SESSION_CLOSE_CODES.flowViolation);
    } finally {
      block = false;
      release();
      await until(() => decrypted, 'the pending decrypt finishing');
      await session.rig.layer.close();
    }
  });

  test.each([1, 3, 16])('many small records (%s bytes) fit their complete sealed frames in the queue', async size => {
    // Arrange
    const session = await open();
    session.conn.pause = true;
    const input = new Uint8Array(size);
    const recordBytes = encodeDaemonRecord({ t: 'data', bytes: toBase64Url(input) }).byteLength;
    let sealedBytes = 0;
    // Act: fill near the byte edge with four records, then admit small records until full.
    for (const bytes of [MAX_DATA_BYTES, MAX_DATA_BYTES, MAX_DATA_BYTES, MAX_DATA_BYTES - 1024]) {
      const chunk = new Uint8Array(bytes);
      expect(requireLink(session.link).write(chunk)).toBe(bytes);
      sealedBytes +=
        encodeDaemonRecord({ t: 'data', bytes: toBase64Url(chunk) }).byteLength + FRAME_HEADER_BYTES + AEAD_TAG_BYTES;
    }
    let small = 0;
    while (requireLink(session.link).write(input) > 0) {
      sealedBytes += recordBytes + FRAME_HEADER_BYTES + AEAD_TAG_BYTES;
      small += 1;
    }
    expect(small).toBeGreaterThan(5);
    // Assert
    expect(sealedBytes).toBeGreaterThan(LINK_MAX_BUFFERED_BYTES / 2);
    expect(sealedBytes).toBeLessThanOrEqual(LINK_MAX_BUFFERED_BYTES);
    await session.rig.layer.close();
  });

  test('a client seal cannot rewind receives completed while it awaited crypto', async () => {
    // Arrange
    let block = false;
    let release = () => {};
    let started = false;
    const crypto = stubbedCrypto({
      seal: async (...args) => {
        if (block) {
          block = false;
          started = true;
          await new Promise<void>(resolve => {
            release = resolve;
          });
        }
        return await relayCrypto.seal(...args);
      },
    });
    const session = await open(undefined, crypto);
    if (!session.opened.ok) throw new Error('no link');
    const link = requireLink(session.link);
    const received: number[] = [];
    session.opened.link.onData(bytes => received.push(bytes[0] ?? 0));
    // Act
    block = true;
    session.opened.link.write(Uint8Array.of(8));
    await until(() => started, 'held seal');
    link.write(Uint8Array.of(1));
    await until(() => received.length === 1, 'receive while sealing');
    release();
    await until(() => session.client.buffered() === 0, 'send committed');
    link.write(Uint8Array.of(2));
    await until(() => received.length === 2 || session.conn.ended !== undefined, 'next receive');
    // Assert
    expect(session.conn.ended).toBeUndefined();
    expect(received).toEqual([1, 2]);
    await session.rig.layer.close();
  });

  test('a partial host write wakes its writer', async () => {
    // Arrange
    const session = await open();
    if (!session.opened.ok) throw new Error('no link');
    let wakes = 0;
    let received = 0;
    requireLink(session.link).onData(() => {
      received += 1;
    });
    session.opened.link.onWritable(() => {
      wakes += 1;
    });
    // Act
    expect(session.opened.link.write(new Uint8Array(MAX_DATA_BYTES + 1))).toBe(MAX_DATA_BYTES);
    await until(() => received === 1, 'partial host write');
    // Assert
    expect(wakes).toBe(1);
    await session.rig.layer.close();
  });

  test('a legal bus frame spanning records completes in both directions', async () => {
    // Arrange
    const session = await open();
    if (!session.opened.ok) throw new Error('no link');
    const host = new FramedTransport<unknown>(session.opened.link, 1024 * 1024);
    const daemon = new FramedTransport<unknown>(requireLink(session.link), 1024 * 1024);
    const atHost: unknown[] = [];
    const atDaemon: unknown[] = [];
    host.onFrame(frame => atHost.push(frame));
    daemon.onFrame(frame => atDaemon.push(frame));
    const input = { payload: 'x'.repeat(3 * MAX_DATA_BYTES) };
    // Act
    expect(host.send(input)).toBe('sent');
    expect(daemon.send(input)).toBe('sent');
    await until(() => atHost.length === 1 && atDaemon.length === 1, 'multi-record bus frames');
    // Assert
    expect(atHost).toEqual([input]);
    expect(atDaemon).toEqual([input]);
    await session.rig.layer.close();
  });

  test('a link without a revocation watcher is refused before admission', async () => {
    // Arrange + Act
    const session = await open(rig => Object.defineProperty(rig.mode, 'watch', { value: undefined }));
    // Assert
    expect(session.opened.ok).toBe(false);
    expect(session.rig.rawLinks).toHaveLength(0);
    await session.rig.layer.close();
  });

  test('queued encoded records stay strictly within 256 KiB', async () => {
    // Arrange
    const session = await open();
    session.conn.pause = true;
    const link = requireLink(session.link);
    const input = new Uint8Array(MAX_DATA_BYTES);
    let encoded = 0;
    // Act
    for (let i = 0; i < 20; i += 1) {
      const taken = link.write(input);
      if (taken === 0) break;
      encoded += encodeDaemonRecord({ t: 'data', bytes: toBase64Url(input.subarray(0, taken)) }).byteLength;
    }
    // Assert
    expect(encoded).toBeGreaterThan(0);
    expect(encoded).toBeLessThanOrEqual(LINK_MAX_BUFFERED_BYTES);
    await session.rig.layer.close();
  });

  test('a full byte queue retains room for its pending renewal control', async () => {
    // Arrange
    const session = await open();
    session.conn.pause = true;
    const link = requireLink(session.link);
    let queued = 0;
    // Act: fill every remaining byte the writer will admit, including short records.
    for (const size of [MAX_DATA_BYTES, 1024, 16, 1]) {
      const input = new Uint8Array(size);
      for (;;) {
        const taken = link.write(input);
        if (taken === 0) break;
        queued += encodeDaemonRecord({ t: 'data', bytes: toBase64Url(input) }).byteLength;
      }
    }
    const renewal = encodeDaemonRecord({
      t: 'renew',
      protocol: SESSION_PROTOCOL_ID,
      nonce: toBase64Url(new Uint8Array(32)),
      expiresAt: session.rig.clock.now(),
    });
    // Assert: the lease may request one renewal while payload is backed up.
    expect(queued + renewal.byteLength).toBeLessThanOrEqual(LINK_MAX_BUFFERED_BYTES);
    await session.rig.layer.close();
  });

  test('a partial daemon write wakes the writer after handoff', async () => {
    // Arrange
    const session = await open();
    const link = requireLink(session.link);
    let wakes = 0;
    link.onWritable(() => {
      wakes += 1;
    });
    // Act
    expect(link.write(new Uint8Array(MAX_DATA_BYTES + 1))).toBe(MAX_DATA_BYTES);
    await until(() => session.conn.received.length >= 3, 'partial record handoff');
    await Promise.resolve();
    // Assert
    expect(wakes).toBe(1);
    await session.rig.layer.close();
  });

  test.each(['close', 'revoke'])(
    'a writable callback that calls %s runs after handoff and cannot reuse its nonce',
    async action => {
      // Arrange
      const session = await open();
      const link = requireLink(session.link);
      session.conn.pause = true;
      for (let i = 0; i < 20 && link.write(new Uint8Array(MAX_DATA_BYTES)) > 0; i += 1) {}
      let pulling = false;
      const callbackDuringPull: boolean[] = [];
      link.onWritable(() => {
        callbackDuringPull.push(pulling);
        if (action === 'close') link.close();
        else session.rig.mode.watches[0]?.revoked();
      });
      // Act
      session.conn.pause = false;
      pulling = true;
      session.conn.pull();
      pulling = false;
      await until(() => session.conn.ended !== undefined, 'terminal record');
      const sequences = session.conn.received.flatMap(bytes => {
        const frame = decodeFrame(bytes);
        return frame.ok && frame.frame.kind === FRAME_KINDS.data ? [frame.frame.sequence] : [];
      });
      // Assert
      expect(callbackDuringPull).toEqual([false]);
      expect(new Set(sequences).size).toBe(sequences.length);
      expect(sequences).toEqual(sequences.map((_, i) => i + 1));
    },
  );

  test('renewing a link never extends it beyond its twelve hour cap', async () => {
    // Arrange
    const leases: number[] = [];
    const session = await open(rig => {
      const after = rig.clock.after;
      rig.clock.after = (delay, callback) => {
        if (delay === 15 * 60_000 || delay === 5 * 60_000) leases.push(delay);
        return after(delay, callback);
      };
    });
    // Act: observe each new lease before advancing the driven clock again.
    for (let minute = 13; minute <= 715; minute += 13) {
      await session.rig.clock.advance(milliseconds(13 * 60_000));
      await until(() => leases.length === minute / 13 + 1, 'the renewed lease');
      expect(session.conn.ended).toBeUndefined();
    }
    await session.rig.clock.advance(milliseconds(5 * 60_000 - 1));
    expect(session.conn.ended).toBeUndefined();
    await session.rig.clock.advance(milliseconds(1));
    await until(() => session.conn.ended !== undefined, 'twelve hour lease cap');
    // Assert
    expect(session.rig.layer.report().lastRefusal).toContain('4441');
    expect(leases.at(-1)).toBe(5 * 60_000);
    expect(session.rig.mode.releases).toBe(1);
  });
});

describe('link lifecycle admission', () => {
  const input: LinkOpen = {
    holder: 'host' as never,
    linkId: 'host',
    session: 'session' as never,
    carrier: 'direct' as never,
  };
  test('an absent dispatch refuses a proved holder', async () => {
    // Arrange
    const refused: string[] = [];
    const subject = new SessionHostLink({
      live: () => true,
      buffered: () => 0,
      queue: () => {},
      opened: () => {},
      refuse: reason => {
        refused.push(reason);
      },
      end: () => {},
    });
    // Act
    await subject.open(undefined, input);
    // Assert
    expect(refused).toEqual(['no host link is served on this daemon']);
  });
  test.each([true, false])(
    'an admission that finishes after the session ended releases its endpoint (%s)',
    async accepted => {
      // Arrange
      let live = true;
      let closed = 0;
      let finish = (_endpoint: LinkEndpoint | undefined) => {};
      const subject = new SessionHostLink({
        live: () => live,
        buffered: () => 0,
        queue: () => {},
        opened: () => {
          throw new Error('late admission');
        },
        refuse: () => {},
        end: () => {},
      });
      const pending = subject.open(
        {
          accept: () =>
            new Promise(resolve => {
              finish = resolve;
            }),
        },
        input,
      );
      // Act
      live = false;
      finish(
        accepted
          ? {
              receive: () => {},
              closed: () => {
                closed += 1;
              },
            }
          : undefined,
      );
      await pending;
      // Assert
      expect(closed).toBe(accepted ? 1 : 0);
    },
  );
});
