import {
  ApiError,
  type ApiResponse,
  type CallContext,
  jsonResponse,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import {
  type BackgroundReport,
  CONVERSATION_SEEN_KIND,
  type FerretId,
  type FerretSignalKind,
  FerretSignalRequestSchema,
} from '../../../../contract/index.ts';
import { parseBody } from '../../http/body.ts';

/**
 * What a harness's own hook says about the ferret it runs in: `POST /v1/ferrets/hook-event`.
 *
 * A hook script runs inside the harness, so it holds the ferret's own session credential (the one `fy` uses in its pane)
 * and nothing else. Four rules keep the route from being a way to act on anyone:
 *
 * - WHICH ferret comes only from the credential (`ferretOf`). The path names none and the body is strict, so a body
 *   that names a ferret is refused whole, never read past. A person's call (no ferret behind it) is refused: a person
 *   speaks for a ferret through `fy signal`, which asks the ferret's helpers' rule.
 * - It is a FACT the harness reported, a kind word and nothing more: no transcript, no command text. The one extra is
 *   the harness's own conversation id, on a `conversation-seen` report alone (`FerretSignalRequestSchema`).
 * - One ferret may report only so often ({@link HookSignalDeps.admit}), a `conversation-seen` report counting in its own
 *   window; over it the answer is `429` and nothing is told.
 * - A ferret the registry does not hold is `404`.
 *
 * The answer carries nothing the hook reads: the script never waits for it.
 */
export interface HookSignalDeps {
  /** The ferret behind the call: its own credential's, never a body's. */
  readonly ferretOf: (call: CallContext) => FerretId | undefined;
  /** Whether the daemon holds this ferret. */
  readonly knows: (ferret: FerretId) => boolean;
  /** Whether this ferret's report is inside its rate limit (counts it when it is; a conversation report has a window of its own). */
  readonly admit: (ferret: FerretId, conversationReport: boolean) => boolean;
  /** Tells whoever listens (the `ferret.signal` hook). */
  readonly report: (ferret: FerretId, kind: FerretSignalKind, background?: BackgroundReport) => void;
  /** A conversation report is the sign that a turn began (a prompt was submitted): it makes the last turn's background word old. */
  readonly began?: (ferret: FerretId) => void;
  /** The conversation id the ferret's harness says it is in now: judged by Ferrets, told to no hook. */
  readonly conversation: (ferret: FerretId, conversation: string) => void;
}

/** The answer to a report taken in: nothing the hook script needs to read. */
const TAKEN = { taken: true } as const;

async function hookSignal(deps: HookSignalDeps, call: CallContext): Promise<ApiResponse> {
  const ferret = deps.ferretOf(call);
  if (ferret === undefined)
    throw new ApiError(403, 'only a ferret reports its own harness hook events', 'not_a_ferret');
  const request = await parseBody(call.request, FerretSignalRequestSchema);
  if (!deps.admit(ferret, request.kind === CONVERSATION_SEEN_KIND))
    throw new ApiError(429, 'this ferret’s hooks are reporting too often; try again in a minute', 'hook_rate_limited');
  if (!deps.knows(ferret)) throw new ApiError(404, 'the daemon holds no such ferret', 'not-found');
  if (request.kind === CONVERSATION_SEEN_KIND) {
    if (request.conversation !== undefined) deps.conversation(ferret, request.conversation);
    deps.began?.(ferret);
  } else deps.report(ferret, request.kind, request.background);
  return jsonResponse(TAKEN, 202);
}

/** `POST /v1/ferrets/hook-event`, keyed for the manifest. */
export function hookSignalRoutes(deps: HookSignalDeps): { readonly 'POST /v1/ferrets/hook-event': RouteHandler } {
  return { 'POST /v1/ferrets/hook-event': async call => await hookSignal(deps, call) };
}
