import { signedChallenge, type SignedWords, type YesKey, type YesProof, yesKeyText } from '../../contract/index.ts';

/**
 * A PASSKEY OF THE OWNER'S in software: a real P-256 key, the bytes laid out as an authenticator lays them out, the signature in DER. Nothing of
 * the worker's check is replaced: a proof that holds does so because its bytes are right.
 */
export const PAGE = 'https://app.example';

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');
const utf8 = (text: string): Uint8Array<ArrayBuffer> => new Uint8Array(new TextEncoder().encode(text));
const sha256 = async (bytes: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', bytes.slice()));

function der(raw: Uint8Array): Uint8Array {
  const integer = (half: Uint8Array): number[] => {
    let start = 0;
    while (start < half.length - 1 && half[start] === 0) start += 1;
    const body = [...half.subarray(start)];
    if ((body[0] as number) >= 0x80) body.unshift(0);
    return [0x02, body.length, ...body];
  };
  const both = [...integer(raw.subarray(0, 32)), ...integer(raw.subarray(32))];
  return Uint8Array.from([0x30, both.length, ...both]);
}

export interface ProofChanges {
  readonly type?: string;
  readonly origin?: string;
  readonly crossOrigin?: boolean;
  /** 0x05: touched and checked. */
  readonly flags?: number;
  readonly rpId?: string;
}

export async function ownerPasskey(origin = PAGE) {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const key: YesKey = {
    algorithm: -7,
    spki: b64(new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey))),
    origin,
  };
  const signChallenge = async (challenge: Uint8Array, changes: ProofChanges = {}): Promise<YesProof> => {
    const client = utf8(
      JSON.stringify({
        type: changes.type ?? 'webauthn.get',
        challenge: b64(challenge),
        origin: changes.origin ?? origin,
        crossOrigin: changes.crossOrigin ?? false,
      }),
    );
    const data = new Uint8Array(37);
    data.set(await sha256(utf8(changes.rpId ?? new URL(origin).hostname)));
    data[32] = changes.flags ?? 0x05;
    const signed = new Uint8Array(data.length + 32);
    signed.set(data);
    signed.set(await sha256(client), data.length);
    const raw = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, signed);
    return { clientDataJSON: b64(client), authenticatorData: b64(data), signature: b64(der(new Uint8Array(raw))) };
  };
  return {
    key,
    text: yesKeyText(key),
    signChallenge,
    sign: async (words: SignedWords, changes?: ProofChanges) =>
      await signChallenge(await signedChallenge(words), changes),
  };
}
