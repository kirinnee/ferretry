import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { RootsPort } from '@ferretry/kernel/contract';
import { type ClaudeAccountIds, claudeAccountIdsOf } from '../../lib/credentials/claude-account.ts';
import { type HostCredentialFacts, localCredentialFacts } from '../../lib/credentials/credential-status.ts';

/**
 * The most a sign-in file may be before it is refused (64 KiB): a real Claude credential file is a few KiB, and one past
 * this is not one. Judged from the handle's own stat BEFORE any read, as for an owned login.
 */
export const MAX_SIGN_IN_FILE_BYTES = 64 * 1024;

/** The one file INSIDE the person's Claude home this adapter opens; the manifest's `harnessFiles` names it too. */
const CLAUDE_CREDENTIAL_FILE = '.credentials.json';

/** The account file Claude Code keeps BESIDE its home; the manifest's `harnessFiles` names it too. */
const CLAUDE_ACCOUNT_FILE = '.claude.json';

/** The most that file may be before it is not read (16 MiB): it grows with every project folder, a few hundred KiB is common. */
export const MAX_ACCOUNT_FILE_BYTES = 16 * 1024 * 1024;

/** The fixed word in front of what is hashed, so the digest is no bare hash of a token anyone else could make. */
const SIGN_IN_DIGEST_WORD = 'ferretry/host-sign-in/1:';

/**
 * A short digest of the sign-in's renewal token: which sign-in the terminal holds, and nothing a person could sign in with. It
 * leaves this module as sixteen hex characters; the token never does. `undefined` when the file names no renewal token or is no JSON.
 */
export function signInDigestOf(text: string): string | undefined {
  try {
    const root = JSON.parse(text) as { readonly claudeAiOauth?: { readonly refreshToken?: unknown } } | null;
    const token = root?.claudeAiOauth?.refreshToken;
    return typeof token === 'string' && token !== ''
      ? createHash('sha256').update(`${SIGN_IN_DIGEST_WORD}${token}`).digest('hex').slice(0, 32)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The person's OWN Claude sign-in file (`store: host`, `<home>/.claude/.credentials.json`), reduced HERE, by the shared
 * parser, to its expiry and shape (presence flags, the expiry instant, the ended word): the text and every token in it
 * stay inside this function and never reach the caller. Read through the kernel's
 * `RootsPort.harnessFile`, which names this one file (never a folder, never a write, never a link) and refuses anything
 * the manifest did not declare.
 *
 * `absent` means nothing is there to read (macOS keeps this login in the keychain, which is not read here), and
 * `unreadable` means something is there that cannot be read. Neither condemns a login, and neither says why from the
 * file's content or a caught message: the reasons are fixed sentences.
 *
 * GAP: a Claude home moved with `CLAUDE_CONFIG_DIR` is not reachable (a plugin cannot read the person's shell
 * variables, as Runtimes' host scan states); that login keeps the host answer.
 */
export async function readHostClaudeCredential(
  roots: Pick<RootsPort, 'harnessFile'>,
  userHome: string,
): Promise<HostCredentialFacts> {
  try {
    const file = roots.harnessFile(join(userHome, '.claude', CLAUDE_CREDENTIAL_FILE));
    const stat = await file.stat();
    if (stat === undefined) return { outcome: 'absent' };
    if (stat.size > MAX_SIGN_IN_FILE_BYTES)
      return { outcome: 'unreadable', reason: 'the file is larger than a sign-in file can be' };
    const text = await file.readText(MAX_SIGN_IN_FILE_BYTES);
    const signIn = signInDigestOf(text);
    return {
      outcome: 'found',
      facts: localCredentialFacts('claude', { outcome: 'found', blob: text }, undefined),
      ...(signIn === undefined ? {} : { signIn }),
    };
  } catch {
    return { outcome: 'unreadable', reason: 'the file could not be read' };
  }
}

/**
 * The two ids of the account the person's OWN Claude sign-in belongs to (`store: host`): `oauthAccount.accountUuid` and
 * `.organizationUuid` of `<home>/.claude.json`, which Claude Code compares a conversation's owner records with. Both or
 * nothing. The file also holds the person's projects and server settings: it is parsed HERE, only the two ids leave, and no
 * failure says anything of its content. Read at each question through `RootsPort.harnessFile` (this one file, no link).
 *
 * GAP: the same as above, a Claude home moved with `CLAUDE_CONFIG_DIR` keeps this file inside that home and is not reachable.
 */
export async function readHostClaudeAccount(
  roots: Pick<RootsPort, 'harnessFile'>,
  userHome: string,
): Promise<ClaudeAccountIds | undefined> {
  try {
    const file = roots.harnessFile(join(userHome, CLAUDE_ACCOUNT_FILE));
    const stat = await file.stat();
    if (stat === undefined || stat.size > MAX_ACCOUNT_FILE_BYTES) return undefined;
    return claudeAccountIdsOf(await file.readText(MAX_ACCOUNT_FILE_BYTES));
  } catch {
    return undefined;
  }
}
