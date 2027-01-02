/**
 * WHAT CLAUDE CODE IS TOLD SO THAT A LONG UNATTENDED RUN IS NOT CUT SHORT, the one place for a ferret's start and for the command a
 * person starts by hand (`runtimes-kit/words.ts`). None is a permission. In a ferret they stand beneath the person's own settings.
 */

/** Claude deletes chats older than this many days each time it starts; without a setting after 30. */
export const CLAUDE_KEPT_CHATS = { cleanupPeriodDays: 90 } as const;

/** A shell command's time when Claude names none (Claude's own is 2 minutes), and an MCP server's time to come up. */
export const CLAUDE_WAIT_ENV = { BASH_DEFAULT_TIMEOUT_MS: '600000', MCP_TIMEOUT: '60000' } as const;

export function withUnattended(own: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const env = typeof own.env === 'object' && own.env !== null && !Array.isArray(own.env) ? own.env : {};
  return { ...CLAUDE_KEPT_CHATS, ...own, env: { ...CLAUDE_WAIT_ENV, ...env } };
}
