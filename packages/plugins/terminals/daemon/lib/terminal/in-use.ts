import type { TerminalInUse } from '../../../contract/index.ts';
import { isShellForeground } from '../agent-tools/policy.ts';

/** The longest program name carried on the wire: what the contract allows for a name. */
const NAME_LIMIT = 64;

/**
 * Who is using a terminal, from the two facts the daemon already holds.
 *
 * A ferret that is typing into it (its driving marker is up) wins: that is somebody's turn in progress. Otherwise a pane
 * whose foreground program is not a shell is a job the shell is running, and closing the terminal would end it. A shell
 * sitting at its prompt, or a foreground tmux did not name, is not in use.
 */
export function terminalInUse(driving: string | undefined, foreground: string | undefined): TerminalInUse | undefined {
  if (driving !== undefined) return { by: 'ferret', name: driving.slice(0, NAME_LIMIT) || 'a ferret' };
  const program = foreground?.trim() ?? '';
  if (program === '' || isShellForeground(program)) return undefined;
  return { by: 'job', name: program.slice(0, NAME_LIMIT) };
}
