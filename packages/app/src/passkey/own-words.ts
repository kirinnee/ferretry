/**
 * A SIGNATURE OVER THE PAGE'S OWN WORDS, for somebody who is not the daemon (a worker computer that checks the owner's yes itself).
 *
 * It is NOT {@link assertPasskey}, and the two can never do each other's work. That one signs what a daemon sends: exactly 32 bytes, with a
 * passkey the daemon names. This one signs what THIS PAGE counted from what it shows: always longer, with a passkey the page knows by itself.
 * So a daemon cannot have such a signature by asking for an unlock.
 *
 * THE PASSKEY'S ID STAYS HERE. It is given back beside the signature for the page to remember, never as a part of what is sent.
 */
import { fromBase64Url } from '../session/session-transport.ts';
import { type CredentialsPort, PasskeyCeremonyError, passkeyCredential } from './ceremony.ts';
import { credentialFields } from './credential-bytes.ts';

/** A daemon's challenge is this long; the page's own words never are. */
const DAEMON_CHALLENGE_BYTES = 32;

export interface OwnWordsSigned {
  /** What may be sent. */
  readonly proof: { readonly clientDataJSON: string; readonly authenticatorData: string; readonly signature: string };
  /** The id of the passkey that signed. For this page's own store alone. */
  readonly passkey: string;
}

export async function signOwnWords(
  port: CredentialsPort,
  words: {
    readonly challenge: Uint8Array;
    readonly rpId: string;
    /** The passkey, when this page knows its id. Absent: the browser offers the person what it has for this address. */
    readonly passkey?: string;
  },
  supported: boolean = typeof PublicKeyCredential !== 'undefined',
): Promise<OwnWordsSigned> {
  if (words.challenge.length <= DAEMON_CHALLENGE_BYTES)
    throw new TypeError('These words could be taken for a challenge of a machine, so they are not signed.');
  if (!supported) throw new PasskeyCeremonyError('unsupported');
  const id = words.passkey === undefined ? undefined : fromBase64Url(words.passkey);
  const fields = credentialFields(
    await passkeyCredential(() =>
      port.get({
        publicKey: {
          challenge: words.challenge.slice().buffer as ArrayBuffer,
          rpId: words.rpId,
          userVerification: 'required',
          ...(id === undefined || id === null
            ? {}
            : { allowCredentials: [{ type: 'public-key', id: id.slice().buffer as ArrayBuffer }] }),
        },
      }),
    ),
    ['clientDataJSON', 'authenticatorData', 'signature'],
  );
  if (fields === undefined) throw new PasskeyCeremonyError('unreadable');
  const { clientDataJSON, authenticatorData, signature } = fields;
  return { proof: { clientDataJSON, authenticatorData, signature }, passkey: fields.rawId };
}
