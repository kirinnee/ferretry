import { ACCESS_TOKEN_VARIABLE } from './constants.ts';
import { type RenewAnswer, RenewAnswerSchema, renewPath } from './wire.ts';

/**
 * The agent's half of the renewal (docs/chatgpt-sign-in.md › the second documented exception). `fy acp` builds one with the
 * ferret's own id and a `post` that carries the ferret's session credential; the provider adapter calls `renewKey()` on a
 * 401 or shortly before `expiresAt` and uses the answer for the next request ONLY (never stored, never logged).
 *
 * `fy acp`'s slim root composes it (`packages/cli/src/lib/entry/acp-renewal.ts`) and the agent hands it to `createProvider` as `renewKey`.
 */
export interface RenewTransport {
  /** POSTs JSON to the daemon as the ferret (its own credential). `status` 0 means "could not reach the daemon". */
  post(path: string, body: unknown): Promise<{ readonly status: number; readonly json: unknown }>;
}

export type RenewResult =
  | { readonly ok: true; readonly token: string; readonly expiresAt: string }
  | { readonly ok: false; readonly sentence: string; readonly signInNeeded: boolean };

export function chatgptRenewKey(ferretId: string, transport: RenewTransport): () => Promise<RenewResult> {
  return async () => {
    let answered: { readonly status: number; readonly json: unknown };
    try {
      answered = await transport.post(renewPath(ferretId), { variable: ACCESS_TOKEN_VARIABLE });
    } catch {
      return {
        ok: false,
        sentence: 'Ferretry could not be reached to renew the ChatGPT sign-in.',
        signInNeeded: false,
      };
    }
    if (answered.status === 200) {
      const parsed = RenewAnswerSchema.safeParse(answered.json);
      if (parsed.success) {
        const answer: RenewAnswer = parsed.data;
        return { ok: true, token: answer.token, expiresAt: answer.expiresAt };
      }
      return {
        ok: false,
        sentence: 'Ferretry answered the ChatGPT renewal in a way this agent does not understand.',
        signInNeeded: false,
      };
    }
    if (answered.status === 409)
      return {
        ok: false,
        sentence: 'The ChatGPT sign-in can no longer be renewed. Sign in with ChatGPT again in Ferretry.',
        signInNeeded: true,
      };
    if (answered.status === 429)
      return { ok: false, sentence: 'Too many renewals were asked for; wait a minute.', signInNeeded: false };
    return {
      ok: false,
      sentence: 'Ferretry refused to renew the ChatGPT sign-in for this agent.',
      signInNeeded: false,
    };
  };
}
