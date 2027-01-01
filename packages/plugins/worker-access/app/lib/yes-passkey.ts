import { createPasskey, type CredentialsPort, signOwnWords } from '@ferretry/app';
import {
  signedChallenge,
  type SignedWords,
  type YesKey,
  type YesProof,
  yesKeyMark,
  yesKeyText,
} from '@ferretry/plugin-remotes/contract';
import {
  fromBase64Url,
  relyingPartyId,
  toBase64Url,
  verifyRegistration,
  WebCryptoPasskeyCrypto,
} from '@ferretry/plugin-access/passkey-check';

/**
 * THE PASSKEY FOR WORKER COMPUTERS, the page's half. The page makes it, reads its public half out of the browser's answer and hands that
 * to the person as a word to carry to the worker. The daemon is not asked and is never told the passkey's id.
 */

/** What the passkey is called where the phone lists its passkeys: the person must be able to tell it from the one that unlocks. */
export const YES_PASSKEY_NAME = 'Ferretry, worker computers';

export interface YesPasskeyPorts {
  readonly credentials: CredentialsPort;
  readonly origin: string;
  readonly random: (bytes: number) => Uint8Array;
  /** Where THIS page remembers the passkey's id. Nothing of it is ever sent. */
  readonly store: { read(): string | undefined; write(id: string): void };
}

export interface MadeYesPasskey {
  /** What the worker is told: `fyw … --yes-from <text>`. */
  readonly text: string;
  /** The signs the worker shows too. */
  readonly mark: string;
}

const crypto = new WebCryptoPasskeyCrypto();
const bytesOf = (text: string): Uint8Array => fromBase64Url(text) ?? new Uint8Array(0);

/** Makes the passkey on this device. Throws the ceremony's own errors, with their sentences. */
export async function makeYesPasskey(ports: YesPasskeyPorts): Promise<MadeYesPasskey> {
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
  if (!read.ok) throw new Error('This browser made a passkey the app cannot read, so it is not used. Try another browser or phone.');
  const key: YesKey = { algorithm: read.algorithm, spki: toBase64Url(read.publicKeySpki), origin: ports.origin };
  ports.store.write(made.credentialId);
  return { text: yesKeyText(key), mark: await yesKeyMark(key) };
}

export interface SignedYes {
  readonly proof: YesProof;
  /** Call it once the worker took the yes: only then is this the right passkey, and its id worth remembering. */
  readonly remember: () => void;
}

/** Signs exactly the words that are shown. */
export async function signYes(ports: YesPasskeyPorts, words: SignedWords): Promise<SignedYes> {
  const known = ports.store.read();
  const signed = await signOwnWords(ports.credentials, {
    challenge: await signedChallenge(words),
    rpId: relyingPartyId(ports.origin),
    ...(known === undefined ? {} : { passkey: known }),
  });
  return { proof: signed.proof, remember: () => ports.store.write(signed.passkey) };
}
