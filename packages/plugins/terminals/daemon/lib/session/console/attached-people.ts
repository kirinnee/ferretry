import { parseAttachedClients, sessionClientsArguments } from '../../tmux/commands.ts';
import type { TmuxCommandPort } from '../../tmux/contracts.ts';

/**
 * HOW MANY PEOPLE HAVE A FERRET'S SESSION OPEN IN A TERMINAL: the tmux clients attached to its session that are not the
 * daemon's own control-mode ones (a person's `tmux attach`, whatever pane it looks at: the session is the ferret's own).
 * `undefined` when tmux refused to list them or answered something unreadable: never read as "nobody".
 */
export async function peopleAttached(
  tmux: Pick<TmuxCommandPort, 'execute'>,
  session: string,
): Promise<number | undefined> {
  const listed = await tmux.execute(sessionClientsArguments(session));
  return listed.code === 0 ? parseAttachedClients(listed.stdout) : undefined;
}
