/**
 * A key of a profile that does not count beside a login that signs in, said where the person stands: on the runtime's page, at its start
 * and once on the agenda. Claude Code asks about `ANTHROPIC_API_KEY` and has a switch for it, and with the key off the account goes out in
 * its place. Names only, never a value.
 */
const ASKED_KEY = 'ANTHROPIC_API_KEY';

/** Whether that key is among the names that are left out. */
export const leavesKey = (leftOut: readonly string[]): boolean => leftOut.includes(ASKED_KEY);

/**
 * What keeps the gateway working. MEASURED on Claude Code 2.1.358: `ANTHROPIC_API_KEY` goes out as `x-api-key`, `ANTHROPIC_AUTH_TOKEN` as
 * `authorization`, and what `apiKeyHelper` prints as both.
 */
export const KEEP_THE_KEY =
  'To use the gateway with this key, change the name of the key there to ANTHROPIC_AUTH_TOKEN. If the gateway then refuses it, let apiKeyHelper print the key instead.';

/** Why, and what to do, for a runtime that leaves such a key out; nothing for any other. */
export const leftKeySentence = (profile: string, leftOut: readonly string[]): string | undefined =>
  leavesKey(leftOut)
    ? `The profile "${profile}" has ${ASKED_KEY} and the address of a gateway. They are not used: Claude Code can send the account of this login in place of that key, and an account goes to its maker only. ${KEEP_THE_KEY}`
    : undefined;
