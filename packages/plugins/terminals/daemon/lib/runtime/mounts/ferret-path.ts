import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import { ApiError, type CallContext, decodeParameter, type FerretId } from '@ferretry/kernel/contract';

/** Whether a ferret is held: the one question these routes ask Ferrets before acting (today's `sessions.get`). */
export type FerretDirectory = Pick<FerretsApi, 'get'>;

/** The ferret named in the path (`:ferretId`), decoded; a traversal or a separator is refused. */
export function pathFerret(call: CallContext): string {
  const decoded = decodeParameter(call.params.get('ferretId') ?? '');
  if (decoded === undefined || decoded === '')
    throw new ApiError(400, 'the ferret id in the path is not usable', 'invalid_session_id');
  return decoded;
}

/** 404 for a ferret this daemon does not hold. */
export async function knownFerret(ferrets: FerretDirectory, id: string): Promise<void> {
  if ((await ferrets.get(id as FerretId)) === undefined) throw new ApiError(404, `no ferret ${id}`, 'not-found');
}

/**
 * The one sentence for a ferret that runs as an agent process (the ACP runner, e.g. dsh): there is no tmux pane, so there is
 * nothing to attach to, type into or list processes under. The CLI prints it as it is.
 */
export const NO_TERMINAL_SENTENCE =
  'This ferret runs as an agent process, not in a terminal, so there is nothing to attach to or type into. Use its chat.';

/**
 * A ferret whose pane a route is about to read or write: 404 for one this daemon does not hold, 409 `no_terminal` for one that
 * runs on a runner with no pane. A record that does not say its runner is a tmux ferret (the only runner there was).
 */
export async function paneFerret(ferrets: FerretDirectory, id: string): Promise<void> {
  const ferret = await ferrets.get(id as FerretId);
  if (ferret === undefined) throw new ApiError(404, `no ferret ${id}`, 'not-found');
  if (ferret.runner !== undefined && ferret.runner !== 'tmux')
    throw new ApiError(409, NO_TERMINAL_SENTENCE, 'no_terminal');
}
