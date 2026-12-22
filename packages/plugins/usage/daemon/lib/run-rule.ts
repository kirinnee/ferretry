/**
 * THE ONE RULE for what a result does to the run the call ITSELF started (Command cost and Time both call it, so they cannot
 * count a command two ways: `command-agree.test.ts` replays stories through both).
 *
 * `left` is what the result leaves running (Claude's background task, Codex's sessions: one script can leave several). For a call
 * that is a poll (one that also starts commands) only the handles nobody holds already are its own. Then:
 *  - a session still open that comes back in a call which polled nothing (`write_stdin` with the session in a variable) is the
 *    SAME command going on, and the call is no run (`goes-on`); only `session:` handles, because a `cell:` number starts again
 *    after a restart and is a new command;
 *  - handles left over (and no error) start the call's run, which goes on beside (`opens`);
 *  - otherwise the run ended with this result (`ends`).
 */
export type OwnRun = 'ends' | 'opens' | 'goes-on';

export interface OwnRunOutcome {
  readonly run: OwnRun;
  /** The sessions already open that came back (`goes-on`), and the handles the run now holds (`opens`). */
  readonly again: readonly string[];
  readonly rest: readonly string[];
}

export function ownRun(input: {
  readonly left: readonly string[];
  readonly polls: boolean;
  readonly isOpen: (handle: string) => boolean;
  readonly isError: boolean;
}): OwnRunOutcome {
  const mine = input.polls ? input.left.filter(handle => !input.isOpen(handle)) : input.left;
  const again = input.polls ? [] : mine.filter(handle => handle.startsWith('session:') && input.isOpen(handle));
  const rest = again.length === 0 ? mine : mine.filter(handle => !again.includes(handle));
  const run = input.isError ? 'ends' : rest.length > 0 ? 'opens' : again.length > 0 ? 'goes-on' : 'ends';
  return { run, again, rest };
}
