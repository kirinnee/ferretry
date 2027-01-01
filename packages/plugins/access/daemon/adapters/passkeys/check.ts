/**
 * ACCESS'S PASSKEY CHECK FOR A PROGRAM THAT IS NOT THE DAEMON (`@ferretry/plugin-access/passkey-check`): the worker, which judges the owner's
 * yes to commands itself, and the page that makes the passkey for it and reads its public half out of the browser's answer. One reading
 * of WebAuthn in the whole product: nobody writes a second one. Pure checks over the platform's WebCrypto; no store, no key of ours.
 */
export { relyingPartyId, verifyRegistration, verifyStoredAssertion } from '../../lib/passkeys/verifier.ts';
export { fromBase64Url, toBase64Url } from '../../lib/proof/binary.ts';
export { WebCryptoPasskeyCrypto } from './webcrypto-passkey-crypto.ts';
