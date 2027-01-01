import { signOwnWords } from '@ferretry/app';
import { relyingPartyId } from '@ferretry/plugin-access/passkey-check';
import { signedChallenge, type SignedWords, type YesProof } from '@ferretry/plugin-remotes/contract';
import type { YesPasskeyPorts } from './kept-passkey.ts';

export interface SignedYes {
  readonly proof: YesProof;
  /** Call it once the worker took the yes: only then is this the right passkey, and its id worth remembering. */
  readonly remember: () => void;
}

/** Signs exactly the words that are shown. */
export async function signYes(ports: YesPasskeyPorts, words: SignedWords): Promise<SignedYes> {
  const kept = ports.store.read();
  const signed = await signOwnWords(ports.credentials, {
    challenge: await signedChallenge(words),
    rpId: relyingPartyId(ports.origin),
    ...(kept === undefined ? {} : { passkey: kept.id }),
  });
  return {
    proof: signed.proof,
    remember: () => {
      if (kept?.id !== signed.passkey) ports.store.write({ id: signed.passkey });
    },
  };
}
