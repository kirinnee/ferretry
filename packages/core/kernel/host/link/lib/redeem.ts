/**
 * THE HOST'S SIDE OF PAIRING (docs/pairing.md "Pairing a host"): present a `--host` code and the host's PUBLIC key on a handshaken
 * session, and learn the id the daemon registered the key under. It is the ordinary `pair` record of §14: the same two-minute
 * single-use code, the same proof (the key signs this session's transcript), the same one answer for every refusal. What differs is
 * only what the daemon makes of it, which the code decided when the owner minted it.
 *
 * The private half never leaves the signer. This module holds no state: the caller keeps the id the daemon answers.
 */
import { z } from 'zod';
import { recordBytes, type SessionClient } from '../../session/client/lib/client.ts';
import {
  devicePairMessage,
  RELAY_SESSION_CONCLUDED_CLOSE_CODE,
  RELAY_SESSION_CONCLUDED_CLOSE_REASON,
  SESSION_PROTOCOL_ID,
  toBase64Url,
  utf8Text,
} from '../../session/wire/index.ts';
import { LINK_ID_PATTERN } from '../../session/wire/link.ts';

/** The part of a handshaken client a redemption uses. */
export type RedeemClient = Pick<SessionClient, 'transcript' | 'send' | 'onRecord' | 'onEnd' | 'close'>;

/** The host's key as a redemption needs it: the public half to register, and a signer. */
export interface HostKeyPair {
  /** Ed25519 SubjectPublicKeyInfo, unpadded base64url. */
  readonly spki: string;
  sign(message: Uint8Array): Promise<Uint8Array>;
}

export type Redeemed = { readonly ok: true; readonly hostId: string } | { readonly ok: false; readonly reason: string };

/** What the daemon answers a redemption with, read with a schema that keeps only the id. */
const DaemonAnswer = z.union([
  z.object({ t: z.literal('paired'), response: z.object({ deviceId: z.string().regex(LINK_ID_PATTERN) }) }),
  z.object({ t: z.literal('pair-refused') }),
]);

const REFUSED = 'the daemon did not accept the code: it is wrong, spent or expired, or this key is already paired';

export async function redeemHostCode(
  client: RedeemClient,
  key: HostKeyPair,
  attempt: { readonly code: string; readonly name: string },
): Promise<Redeemed> {
  const transcript = client.transcript;
  if (transcript === undefined) return { ok: false, reason: 'the session has no handshake to sign' };
  const proof = toBase64Url(await key.sign(devicePairMessage(transcript, key.spki)));
  return await new Promise<Redeemed>(resolve => {
    const stop = client.onRecord(plaintext => {
      const text = utf8Text(plaintext);
      let answer: z.infer<typeof DaemonAnswer> | undefined;
      try {
        const parsed = text === null ? undefined : DaemonAnswer.safeParse(JSON.parse(text));
        answer = parsed?.success === true ? parsed.data : undefined;
      } catch {
        answer = undefined;
      }
      stop();
      if (answer?.t === 'paired') resolve({ ok: true, hostId: answer.response.deviceId });
      else resolve({ ok: false, reason: answer === undefined ? 'the daemon answered something unreadable' : REFUSED });
      client.close(RELAY_SESSION_CONCLUDED_CLOSE_CODE, RELAY_SESSION_CONCLUDED_CLOSE_REASON);
    });
    client.onEnd(() => resolve({ ok: false, reason: 'the session ended before the daemon answered' }));
    client.send(
      recordBytes({
        t: 'pair',
        protocol: SESSION_PROTOCOL_ID,
        code: attempt.code,
        deviceName: attempt.name,
        deviceKey: key.spki,
        proof,
      }),
    );
  });
}
