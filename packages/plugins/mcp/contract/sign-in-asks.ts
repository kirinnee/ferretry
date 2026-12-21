import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';

/**
 * ONE "SIGN IN AGAIN" REQUEST PER SERVER PER EPISODE (docs/mcp-oauth.md › The sign-in-again request). An episode begins when a server
 * first needs a sign-in (a launch left it out because no token is held, or its provider refused a renewal) and ends when a sign-in
 * FINISHES. While it is open nothing is asked twice, whatever the owner did with the request ("Not now", ignored, dismissed).
 * Names and ids only: never a token, an address or a credential.
 */
export const McpSignInEpisodeSchema = z.strictObject({
  /** The server's component name. */
  server: z.string().min(1).max(256),
  /** Why it began: no token was held when a ferret launched, or the provider refused to renew the sign-in. */
  reason: z.enum(['no-token', 'refused']),
  /** When it began (epoch ms): part of the request's key, so each episode is its own request. */
  since: z.number().int().nonnegative(),
  /** New episodes use a random identity; absent only in a ledger written by an older daemon. */
  id: z.string().uuid().optional(),
  /** Sign-in finished; retained until Asks acknowledges withdrawal. */
  closing: z.literal(true).optional(),
  /** The request that was raised, once it was. Absent until the Asks port answered. */
  askId: z.string().min(1).max(256).optional(),
});
export type McpSignInEpisode = z.infer<typeof McpSignInEpisodeSchema>;

export const McpSignInAsksFileSchema = z.strictObject({
  format: z.literal(1),
  episodes: z.array(McpSignInEpisodeSchema).max(1_024),
});
export type McpSignInAsksFile = z.infer<typeof McpSignInAsksFileSchema>;

export const EMPTY_MCP_SIGN_IN_ASKS: McpSignInAsksFile = { format: 1, episodes: [] };

/** `state/mcp/sign-in-asks.json`: the episodes that are open, so a daemon restart never raises the same request twice. */
export const MCP_SIGN_IN_ASKS_STATE = defineState({
  name: 'sign-in-asks',
  path: 'sign-in-asks.json',
  store: 'json',
  format: 1,
  maxBytes: 1024 * 1024,
  schema: McpSignInAsksFileSchema,
});
