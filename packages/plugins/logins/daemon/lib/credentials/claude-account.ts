/** The two ids Claude Code compares a conversation's owner records with. Ids only: never an email, a name or a token. */
export interface ClaudeAccountIds {
  readonly accountUuid: string;
  readonly organizationUuid: string;
}

const recordOf = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;

const idOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;

/**
 * The ids in the text of a Claude account file (`.claude.json`): `oauthAccount.accountUuid` and `.organizationUuid`, both or
 * nothing. No other key is looked at, and a text that is no JSON is nothing, never an error that could quote it. Pure.
 */
export function claudeAccountIdsOf(text: string): ClaudeAccountIds | undefined {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return undefined;
  }
  const account = recordOf(recordOf(root)?.oauthAccount);
  const accountUuid = idOf(account?.accountUuid);
  const organizationUuid = idOf(account?.organizationUuid);
  return accountUuid === undefined || organizationUuid === undefined ? undefined : { accountUuid, organizationUuid };
}
