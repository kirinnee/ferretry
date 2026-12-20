/**
 * THE HOST'S SIDE OF A LINK SESSION (docs/relay-protocol.md §18): present the host key, wait for the daemon's sealed
 * acceptance, then carry the process bus as sealed `bytes` records. What comes out is a {@link ByteLink}: the same
 * one-thing-in-common a message port, a pipe and a socket are to the bus, so the bus transport sits on it unchanged.
 *
 * The lease is the session's (§14): the daemon asks a `renew` ahead of the end and this answers it with the same key; a
 * lease that cannot be renewed (the 12-hour cap, a revoked host) ends the session and the reconnect loop above takes over.
 */
import type { Cancel } from '../../../contract/ports/clock.ts';
import type { ByteLink } from '../../../bus/lib/framed.ts';
import { recordBytes, type SessionClient } from '../../session/client/lib/client.ts';
import {
  fromBase64Url,
  linkAuthMessage,
  linkRenewMessage,
  MAX_DATA_BYTES,
  SESSION_CLOSE_CODES,
  SESSION_PROTOCOL_ID,
  toBase64Url,
  utf8Text,
} from '../../session/wire/index.ts';
import { z } from 'zod';

/** The part of a handshaken {@link SessionClient} a link needs: a suite stands in for the rest. */
export type LinkClient = Pick<
  SessionClient,
  'transcript' | 'send' | 'buffered' | 'onRecord' | 'onEnd' | 'onDrained' | 'close'
>;

/** The host key as this module uses it: an id the daemon knows it by, and a signer. The private half never leaves the signer. */
export interface HostKeySigner {
  readonly linkId: string;
  /** Ed25519 over `message` with the host key, as raw signature bytes. */
  sign(message: Uint8Array): Promise<Uint8Array>;
}

/** The most queued plaintext a link holds before `write` takes nothing: one credit window of full records. */
const LINK_WRITE_BUFFER_BYTES = 4 * MAX_DATA_BYTES;

/** The records the daemon sends on a link session, read with a closed schema: anything else ends the session. */
const DaemonLinkRecord = z.union([
  z.strictObject({
    t: z.literal('link-opened'),
    protocol: z.literal(SESSION_PROTOCOL_ID),
    accessExpiresAt: z.string(),
  }),
  z.strictObject({
    t: z.literal('renew'),
    protocol: z.literal(SESSION_PROTOCOL_ID),
    nonce: z.string(),
    expiresAt: z.string(),
  }),
  z.strictObject({ t: z.literal('data'), bytes: z.string() }),
  z.strictObject({
    t: z.literal('session-end'),
    protocol: z.literal(SESSION_PROTOCOL_ID),
    code: z.number(),
    reason: z.string(),
  }),
]);

export type OpenedLink =
  | { readonly ok: true; readonly link: ByteLink }
  | { readonly ok: false; readonly reason: string };

function parseRecord(plaintext: Uint8Array): z.infer<typeof DaemonLinkRecord> | null {
  const text = utf8Text(plaintext);
  if (text === null) return null;
  try {
    const parsed = DaemonLinkRecord.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Present the credential on a handshaken client and wait for `link-opened`. The refusal is one sentence whatever the cause,
 * as the daemon's is: the end of the session says it, and this only reports that the link did not open.
 */
export async function openHostLink(
  client: LinkClient,
  signer: HostKeySigner,
  appSession: string,
  /** Told when the daemon, sealed, ends the session as revoked (`4406`): at the open or later. */
  revoked?: () => void,
): Promise<OpenedLink> {
  const transcript = client.transcript;
  if (transcript === undefined) return { ok: false, reason: 'the session has no handshake to sign' };
  const proof = toBase64Url(await signer.sign(linkAuthMessage(transcript, signer.linkId, appSession)));
  const data = new Set<(bytes: Uint8Array) => void>();
  const writable = new Set<() => void>();
  const closed = new Set<() => void>();
  let ended = false;

  const opened = new Promise<boolean>(resolve => {
    const stopRecords = client.onRecord(plaintext => {
      const record = parseRecord(plaintext);
      if (record === null) {
        client.close(SESSION_CLOSE_CODES.protocolError, 'unreadable link record');
        return;
      }
      if (record.t === 'link-opened') {
        resolve(true);
        return;
      }
      if (record.t === 'renew') {
        // A key that cannot sign the renewal ends the session; the lease would end it a moment later anyway.
        signer.sign(linkRenewMessage(transcript, record.nonce)).then(
          signature => {
            client.send(recordBytes({ t: 'renewed', protocol: SESSION_PROTOCOL_ID, proof: toBase64Url(signature) }));
          },
          () => client.close(SESSION_CLOSE_CODES.authRejected, 'the host key could not sign the renewal'),
        );
        return;
      }
      if (record.t === 'data') {
        const bytes = fromBase64Url(record.bytes);
        if (bytes === null) client.close(SESSION_CLOSE_CODES.protocolError, 'unreadable link bytes');
        else for (const listener of [...data]) listener(bytes);
        return;
      }
      // `session-end` is sealed ahead of the carrier's own close; it ends the session. Only here is "revoked" heard: the
      // carrier's close code is not the daemon's word.
      if (record.code === SESSION_CLOSE_CODES.linkRevoked) revoked?.();
      client.close(record.code, record.reason);
    });
    client.onEnd(() => {
      stopRecords();
      ended = true;
      resolve(false);
      for (const listener of [...closed]) listener();
      closed.clear();
      data.clear();
      writable.clear();
    });
  });

  client.send(recordBytes({ t: 'link', protocol: SESSION_PROTOCOL_ID, linkId: signer.linkId, appSession, proof }));
  if (!(await opened)) return { ok: false, reason: 'the daemon did not accept the link' };

  let blocked = false;
  const stopDrained = client.onDrained(() => {
    if (!blocked || client.buffered() >= LINK_WRITE_BUFFER_BYTES / 2) return;
    blocked = false;
    for (const listener of [...writable]) listener();
  });
  const add = <T>(set: Set<T>, listener: T): Cancel => {
    set.add(listener);
    return () => set.delete(listener);
  };
  const link: ByteLink = {
    write: bytes => {
      if (ended || bytes.length === 0) return 0;
      if (client.buffered() >= LINK_WRITE_BUFFER_BYTES) {
        blocked = true;
        return 0;
      }
      const taken = bytes.subarray(0, MAX_DATA_BYTES);
      if (taken.length < bytes.length) blocked = true;
      client.send(recordBytes({ t: 'data', bytes: toBase64Url(taken) }));
      return taken.length;
    },
    onData: listener => add(data, listener),
    onWritable: listener => add(writable, listener),
    onClose: listener => {
      if (!ended) return add(closed, listener);
      queueMicrotask(listener);
      return () => undefined;
    },
    close: () => {
      stopDrained();
      client.close(SESSION_CLOSE_CODES.protocolError, 'the host closed the link');
    },
  };
  return { ok: true, link };
}
