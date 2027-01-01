import type { YesPasskeyPorts } from '../../app/lib/kept-passkey.ts';
import { fakePasskeys } from './passkeys.ts';

/** A browser that really makes a passkey: a real key, and the browser's answer laid out byte for byte as a phone lays it out (WebAuthn §6.1, §6.5). */

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const joined = (...parts: readonly Uint8Array[]): Uint8Array => Uint8Array.from(parts.flatMap(part => [...part]));
const owned = (bytes: Uint8Array): ArrayBuffer => new Uint8Array(bytes).buffer as ArrayBuffer;
/** CBOR, the two shapes needed here: a short text, and bytes of any length up to 64 KiB. */
const cborText = (text: string): Uint8Array => joined(Uint8Array.of(0x60 | text.length), utf8(text));
const cborBytes = (bytes: Uint8Array): Uint8Array =>
  joined(Uint8Array.of(0x59, bytes.length >> 8, bytes.length & 0xff), bytes);

export const NEW_ID = Uint8Array.of(7, 1, 7, 2, 7, 3, 7, 4);

/** `signsAt` and `format`: what a browser may get wrong, so that the page can not read the passkey. */
export async function browserThatMakes(given: { readonly signsAt?: string; readonly format?: string } = {}) {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const point = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const asked: PublicKeyCredentialCreationOptions[] = [];
  let drawn = 0;
  const { ports: base, kept } = fakePasskeys();
  const ports: YesPasskeyPorts = {
    ...base,
    // Another value at every draw: a challenge that is not the user's id.
    random: count => {
      drawn += 1;
      return new Uint8Array(count).fill(drawn);
    },
    credentials: {
      ...base.credentials,
      create: async options => {
        const { challenge, rp } = options.publicKey as PublicKeyCredentialCreationOptions;
        asked.push(options.publicKey as PublicKeyCredentialCreationOptions);
        const client = {
          type: 'webauthn.create',
          challenge: Buffer.from(challenge as ArrayBuffer).toString('base64url'),
          origin: given.signsAt ?? base.origin,
        };
        const site = new Uint8Array(await crypto.subtle.digest('SHA-256', owned(utf8(rp.id ?? ''))));
        // {1: 2, 3: -7, -1: 1, -2: x, -3: y}
        const key = joined(
          Uint8Array.of(0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21),
          cborBytes(point.subarray(1, 33)),
          Uint8Array.of(0x22),
          cborBytes(point.subarray(33)),
        );
        // Present, verified, a new credential; a counter of 0; no model named.
        const data = joined(
          site,
          Uint8Array.of(0x45, 0, 0, 0, 0),
          new Uint8Array(16),
          Uint8Array.of(0, NEW_ID.length),
          NEW_ID,
          key,
        );
        const attestation = joined(
          Uint8Array.of(0xa3),
          cborText('fmt'),
          cborText(given.format ?? 'none'),
          cborText('attStmt'),
          Uint8Array.of(0xa0),
          cborText('authData'),
          cborBytes(data),
        );
        return {
          type: 'public-key',
          rawId: owned(NEW_ID),
          response: { clientDataJSON: owned(utf8(JSON.stringify(client))), attestationObject: owned(attestation) },
        } as never;
      },
    },
  };
  return {
    ports,
    asked,
    kept,
    /** The public half as the platform itself writes it. */
    spki: Buffer.from(await crypto.subtle.exportKey('spki', pair.publicKey)).toString('base64url'),
  };
}
