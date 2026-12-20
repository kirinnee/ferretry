/**
 * The command a death cut off (design: lifecycle "Machine restarted": "each command is recorded as it starts and closed when it
 * ends; one still open was cut off. On revive the ferret is told what was cut, and checks its effect before running it again").
 *
 * THE RECORD IS THE FERRET'S OWN TRANSCRIPT. The harness writes a shell call into it when the call starts and its result when the
 * call ends, so the call with no result is the open one: Conversation's `pendingToolUse` already reads exactly that (it is what the
 * command prompt judges). A second record kept beside it would be a second owner of one fact. So this module only words the note;
 * the revive asks Conversation which call was open when the ferret died. Claude only: Codex has no such read yet, and a ferret
 * with no open call, or one that cannot be read, is told nothing.
 *
 * The command is shown to the SAME ferret that ran it, bounded, and never written to the journal or to any other ferret.
 *
 * Pure: no IO, no clock, no globals.
 */

/** The shell call that was open when the ferret died. */
export interface CutCommand {
  readonly command: string;
}

/** How much of the command is shown: enough to recognise it, not a pasted script. */
export const CUT_COMMAND_SHOWN = 300;

/** The command as it is shown: trimmed, one line per line, cut with an ellipsis past {@link CUT_COMMAND_SHOWN}. */
function shown(command: string): string {
  const trimmed = command.trim();
  return trimmed.length <= CUT_COMMAND_SHOWN ? trimmed : `${trimmed.slice(0, CUT_COMMAND_SHOWN)}…`;
}

/**
 * What the revived ferret is told about its cut-off command. An auto ferret is also told what to do about it; an interactive one
 * (a person types there) gets the fact only, as it gets the rest of the notice.
 */
export function cutCommandNote(cut: CutCommand, mode: 'auto' | 'interactive'): string {
  const fact = `This command was running, or waiting to run, when your terminal ended, so it was cut off: ${shown(cut.command)}`;
  if (mode === 'interactive') return fact;
  return `${fact}\nIt may have changed part of what it was meant to. Before you run it again, check what it already changed (files, git state, services) and run only what is left.`;
}
