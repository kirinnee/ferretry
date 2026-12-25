/**
 * The two ids a Claude account file records for its account (`oauthAccount.accountUuid` and `oauthAccount.organizationUuid`), from the
 * file's text: the terminal's own sign-in has no account file of Logins' to read, and Claude Code compares a conversation's owner records
 * with these two when a ferret resumes on it (a move onto it, a restart of its CLI, a return after a computer restart). Both or nothing, and each only when it has the shape of an id (letters, digits and
 * dashes, 8 to 64 of them): a value that has not is never handed on. The document is parsed only to find the two and dropped; no other
 * key is looked at, nothing is kept, and nothing of the text reaches an answer, a log or an error.
 */
export interface AccountIds {
  readonly accountUuid: string;
  readonly organizationUuid: string;
}

const ID_SHAPE = /^[A-Za-z0-9-]{8,64}$/u;

export function accountIdsOfAccountDocument(text: string | undefined): AccountIds | undefined {
  if (text === undefined) return undefined;
  try {
    const document: unknown = JSON.parse(text);
    const account = (document as { oauthAccount?: unknown } | null)?.oauthAccount as
      | { accountUuid?: unknown; organizationUuid?: unknown }
      | null
      | undefined;
    const accountUuid = account?.accountUuid;
    const organizationUuid = account?.organizationUuid;
    return typeof accountUuid === 'string' &&
      typeof organizationUuid === 'string' &&
      ID_SHAPE.test(accountUuid) &&
      ID_SHAPE.test(organizationUuid)
      ? { accountUuid, organizationUuid }
      : undefined;
  } catch {
    return undefined;
  }
}
