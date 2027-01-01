import { createPasskey } from '@ferretry/app';
import { type YesKey, yesKeyMark, yesKeyText } from '@ferretry/plugin-remotes/contract';
import {
  fromBase64Url,
  relyingPartyId,
  toBase64Url,
  verifyRegistration,
  WebCryptoPasskeyCrypto,
} from '@ferretry/plugin-access/passkey-check';
import type { YesPasskeyPorts } from './kept-passkey.ts';

/** What the passkey is called where a phone lists its passkeys: the person must be able to tell it from the one that unlocks. */
export const YES_PASSKEY_NAME = 'Ferretry, worker computers';

export interface MadePasskey {
  /** What the worker is told: `fyw … --yes-from <text>`. */
  readonly text: string;
  /** The signs the worker shows too. */
  readonly mark: string;
}

const crypto = new WebCryptoPasskeyCrypto();
const bytesOf = (text: string): Uint8Array => fromBase64Url(text) ?? new Uint8Array(0);

/**
 * Makes the passkey on this device. The page reads its public half out of the browser's answer and hands that to the person as a word to
 * carry to the worker; the daemon is not asked. Throws the ceremony's own errors, with their sentences.
 */
export async function makeYesPasskey(ports: YesPasskeyPorts): Promise<MadePasskey> {
  const challenge = ports.random(32);
  const made = await createPasskey(ports.credentials, {
    challenge: toBase64Url(challenge),
    rp: { id: relyingPartyId(ports.origin), name: 'Ferretry' },
    user: { id: toBase64Url(ports.random(32)), name: YES_PASSKEY_NAME, displayName: YES_PASSKEY_NAME },
    pubKeyCredParams: [
      { type: 'public-key', alg: -7 },
      { type: 'public-key', alg: -8 },
      { type: 'public-key', alg: -257 },
    ],
  });
  const read = await verifyRegistration(crypto, {
    clientDataJSON: bytesOf(made.clientDataJSON),
    attestationObject: bytesOf(made.attestationObject),
    expectedChallenge: challenge,
    allowedOrigins: [ports.origin],
  });
  if (!read.ok)
    throw new Error(
      'This browser made a passkey the app cannot read, so it is not used. Try another browser or phone.',
    );
  const key: YesKey = { algorithm: read.algorithm, spki: toBase64Url(read.publicKeySpki), origin: ports.origin };
  const word = { text: yesKeyText(key), mark: await yesKeyMark(key) };
  ports.store.write({ id: made.credentialId, key: word });
  return word;
}
