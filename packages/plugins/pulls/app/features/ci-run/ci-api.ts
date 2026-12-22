/**
 * CI run page, the vocabulary: what names a run's repository and what a failed read says. The reads themselves are the
 * contract's rows (`pullsApi(client).runs(…)`), each answer checked against its row.
 */
import type { RepoScope } from '../../lib/client.ts';

/** What the runs of: a pull request's head commit, or a branch's. */
export type CiTarget = { readonly pr: number } | { readonly branch: string };

/** A project's repository, as every route names it. */
export type CiScope = RepoScope;

/** What a failed read says, in the daemon's own words; a budget pause also says until when (ISO), so the screen says it once. */
export interface CiFailure {
  readonly message: string;
  readonly pausedUntil?: string;
}

export function failureOf(cause: unknown): CiFailure {
  const message = cause instanceof Error ? cause.message : String(cause);
  const body = (cause as { readonly body?: unknown } | null)?.body;
  const until =
    typeof body === 'object' && body !== null ? (body as { readonly pausedUntil?: unknown }).pausedUntil : undefined;
  return typeof until === 'string' && Number.isFinite(Date.parse(until))
    ? { message, pausedUntil: until }
    : { message };
}
