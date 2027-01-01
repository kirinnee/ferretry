import { fromBase64Url, verifyStoredAssertion, WebCryptoPasskeyCrypto } from '@ferretry/plugin-access/passkey-check';
import type { YesKey, YesProof } from '../../contract/index.ts';

const crypto = new WebCryptoPasskeyCrypto();

/**
 * One assertion against one key, by Access's own reading: `webauthn.get`, this very challenge, the one page address the key was made at and the
 * hash of its name, not framed by another page, touched AND checked, and the signature. The passkey's counter is not kept: it is the sign
 * of a copied authenticator, which the worker's own number (used once, five minutes) does not need to stop an answer from being used twice.
 */
export async function checkYes(key: YesKey, proof: YesProof, challenge: Uint8Array): Promise<boolean> {
  const clientDataJSON = fromBase64Url(proof.clientDataJSON);
  const authenticatorData = fromBase64Url(proof.authenticatorData);
  const signature = fromBase64Url(proof.signature);
  const publicKeySpki = fromBase64Url(key.spki);
  if (clientDataJSON === null || authenticatorData === null || signature === null || publicKeySpki === null)
    return false;
  const verdict = await verifyStoredAssertion(crypto, {
    clientDataJSON,
    authenticatorData,
    signature,
    expectedChallenge: challenge,
    passkey: { algorithm: key.algorithm, publicKeySpki, origin: key.origin },
  });
  return verdict.ok;
}
