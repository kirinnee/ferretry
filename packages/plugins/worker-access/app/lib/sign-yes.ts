import { signOwnWords } from '@ferretry/app';
import { relyingPartyId } from '@ferretry/plugin-access/passkey-check';
import { signedChallenge, type SignedWords, type YesProof } from '@ferretry/plugin-remotes/contract';
import type { YesPasskeyPorts } from './kept-passkey.ts';

export interface SignedYes {
  readonly proof: YesProof;
  /** Call it once the worker took the yes: only then is this the right passkey, and its id worth remembering. */
  readonly remember: () => void;
  /** Call it when the worker did not take it. Answers what the person can do about it. */
  readonly refused: () => string;
}

const TAKE_ANOTHER = 'Press again: you can then choose another passkey.';
/** Where the browser offered more than one, the likeliest mistake is the one that unlocks. */
const WRONG_ONE = 'If you took your passkey for unlocking: take the one named “Ferretry, worker computers”.';

/** Signs exactly the words that are shown. */
export async function signYes(ports: YesPasskeyPorts, words: SignedWords): Promise<SignedYes> {
  const kept = ports.store.read();
  const offered = kept?.offerAll === true ? undefined : kept?.id;
  const signed = await signOwnWords(ports.credentials, {
    challenge: await signedChallenge(words),
    rpId: relyingPartyId(ports.origin),
    ...(offered === undefined ? {} : { passkey: offered }),
  });
  return {
    proof: signed.proof,
    remember: () => {
      if (offered !== signed.passkey)
        ports.store.write({ id: signed.passkey, ...(kept?.key === undefined ? {} : { key: kept.key }) });
    },
    refused: () => {
      if (offered === undefined) return WRONG_ONE;
      ports.store.write({ ...kept, id: offered, offerAll: true });
      return TAKE_ANOTHER;
    },
  };
}
