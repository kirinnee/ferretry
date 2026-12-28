/**
 * One tool's part of a login as a login of its own, for the Test of that part: only what the tool is given, so the Test asks the
 * address of THIS part with the key of this part. Another tool's key and address, also one that stands on top, are not in it;
 * the address this tool goes to is, wherever it stands and also when it is hidden. The key
 * stands under the variable the preset's Test names. `undefined` when the login has no such part.
 *
 * WHETHER THE TOOL GETS A KEY AT ALL is asked of the WHOLE login first, because a part alone cannot know it: a tool that gets none has no
 * part to test, and the answer is the sentence that says why. Pure.
 */
import { secretReference, type SecretName, secretReferencesIn } from '@ferretry/core-vault/contract';
import {
  ADDRESS_VARIABLE,
  type AddressedHalf,
  halfGiven,
  restingHalfSentence,
  restingHalves,
} from '../../../contract/resting-halves.ts';
import { holdsAddress } from '../../../contract/maker-hosts.ts';
import type { ProviderPreset } from '../presets/schema.ts';
import type { Credential } from '../shared/credential.ts';
import { isSupportedKind } from '../shared/harness.ts';

export function halfAlone(
  credential: Credential,
  half: AddressedHalf,
  preset: ProviderPreset | undefined,
): Credential | string | undefined {
  const own = credential[half];
  if (own === undefined) return undefined;
  if (restingHalves(credential).includes(half)) return restingHalfSentence(credential, half);
  const {
    claude: _claude,
    codex: _codex,
    copilot: _copilot,
    opencode: _opencode,
    codexProvider: _top,
    ...rest
  } = credential;
  const given = halfGiven(credential, half);
  const kept = Object.fromEntries(
    Object.entries(given.env).filter(
      ([name, value]) =>
        own.env?.[name] !== undefined ||
        given.keyVariables.includes(name) ||
        (name === ADDRESS_VARIABLE[half] && value === given.address) ||
        (secretReferencesIn(value).length === 0 && !holdsAddress(name, credential.preset)),
    ),
  );
  const test = preset?.test;
  const key = given.keys.length === 1 ? given.keys[0] : undefined;
  const asked =
    key !== undefined && (test?.kind === 'request' || test?.kind === 'inference')
      ? { [test.keyVariable]: secretReference(key as SecretName) }
      : {};
  const provider = half === 'codex' ? credential.codex?.codexProvider : undefined;
  // The harness says whose provider the file's own is: without it, another address would not be seen as one.
  return {
    ...rest,
    ...(isSupportedKind(half) ? { harness: half } : {}),
    env: { ...kept, ...asked },
    ...(provider === undefined ? {} : { codexProvider: provider }),
  } as Credential;
}
