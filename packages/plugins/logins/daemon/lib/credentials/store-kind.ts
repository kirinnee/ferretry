/**
 * WHAT A SIGN-IN'S STORE HOLDS, in one word: a key, an account, nothing, or a thing nobody can say. The one place that answers it; a
 * launch and the publish of a runtime both ask it (`LoginsApi.signInKinds`). Only the word leaves: never a value, a name or a parser's text.
 *
 * MEASURED on Codex 0.170.0 and Claude Code 2.1.358 with made-up values: what the tool itself takes out of such a store.
 */
import type { StoreKind } from '../../../contract/index.ts';
import type { CredentialMaterial } from '../shared/identity.ts';
import { byHarness, type HarnessKind } from '../shared/harness.ts';
import { readCodexAuthFacts } from './credential-status.ts';

const recordOf = (text: string): Readonly<Record<string, unknown>> | undefined => {
  try {
    const root = JSON.parse(text) as unknown;
    return root !== null && typeof root === 'object' && !Array.isArray(root)
      ? (root as Readonly<Record<string, unknown>>)
      : undefined;
  } catch {
    return undefined;
  }
};

const isFilled = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '';

/**
 * Codex's `auth.json`. With a key AND an account in it the KEY is what Codex sends, unless the file's mode says `chatgpt`. A mode that
 * names what is not there sends nothing; one this list does not know says nothing.
 */
function codexKind(material: CredentialMaterial): StoreKind {
  const { state } = readCodexAuthFacts(material);
  if (state === 'unreadable') return 'unclear';
  if (material.outcome !== 'found') return 'none';
  const { auth_mode: mode, OPENAI_API_KEY: key } = recordOf(material.blob) as Readonly<Record<string, unknown>>;
  const byKey = isFilled(key) ? ('key' as const) : undefined;
  const byAccount = state === 'tokens' ? ('account' as const) : undefined;
  if (mode === undefined || mode === null) return byKey ?? byAccount ?? 'none';
  if (mode === 'apikey') return byKey ?? 'none';
  return mode === 'chatgpt' ? (byAccount ?? 'none') : 'unclear';
}

/**
 * Claude Code's credentials file. It is never a key: one Claude Code makes at a Console sign-in lies in the home of the window that made
 * it, and a store in another folder is not asked for it.
 */
function claudeKind(material: CredentialMaterial): StoreKind {
  if (material.outcome === 'unreadable') return 'unclear';
  if (material.outcome === 'absent') return 'none';
  const root = recordOf(material.blob);
  if (root === undefined) return 'unclear';
  const account = root.claudeAiOauth;
  if (account === undefined || account === null) return 'none';
  if (typeof account !== 'object' || Array.isArray(account)) return 'unclear';
  const { accessToken, refreshToken } = account as Readonly<Record<string, unknown>>;
  return isFilled(accessToken) || isFilled(refreshToken) ? 'account' : 'none';
}

/** What the store holds, from one read of it. */
export const kindOfStore = (harness: HarnessKind, material: CredentialMaterial): StoreKind =>
  byHarness(harness, { claude: () => claudeKind(material), codex: () => codexKind(material) });

/**
 * A Claude store on a Mac, where the sign-in may lie in the keychain, which is never opened: `account` when the account file that belongs
 * to the store names one. `accountFile` is its text, and nothing when there is no such file.
 *
 * KNOWN: a person who deletes that file and is still signed in in the keychain reads as `none`. It changes a word on the runtime's page
 * and nothing else: beside a Claude login the same lines count, whatever its store holds.
 */
export function keychainKind(fromFile: StoreKind, accountFile: string | undefined): StoreKind {
  if (fromFile !== 'none' || accountFile === undefined) return fromFile;
  const root = recordOf(accountFile);
  if (root === undefined) return 'unclear';
  return root.oauthAccount === undefined || root.oauthAccount === null ? 'none' : 'account';
}
