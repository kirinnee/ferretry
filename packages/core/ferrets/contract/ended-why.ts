import type { FerretEndCause } from './ids.ts';

/**
 * A signal in words. 9 is the one nobody can refuse, and out of memory is what a computer sends it for; it leaves no other trace a user may
 * read, so the words say "may".
 */
export const signalWords = (signal: number): string =>
  signal === 9 ? 'signal 9; the computer may have run out of memory' : `signal ${signal}`;

/**
 * The short reason a ferret's end was nobody's choice, or `undefined` (a stop, a finish, a launch that never ran and said nothing about why, a live ferret). The ONE
 * sentence every surface says: `fy status` ("ended: …") and the app's header ("Ended: …").
 */
export function endedWhy(cause: FerretEndCause | undefined): string | undefined {
  switch (cause?.kind) {
    case 'tmux_crashed':
      return 'its terminal server crashed';
    case 'terminal_gone':
      return cause.explained ?? 'its terminal ended and how it ended was not recorded';
    case 'signal':
      return `the agent was killed by ${signalWords(cause.signal)}`;
    case 'agent_crashed':
      return `the agent exited with code ${cause.exitCode}`;
    case 'clean_exit':
      return 'the agent exited on its own (exit code 0)';
    // A start that failed AND was explained (the harness's or the runner's own fixed sentence): the sentence is the reason.
    case 'start_failed':
      return cause.explained;
    case 'login_ended':
      return 'its login ended, so the agent could not go on';
    default:
      return undefined;
  }
}
