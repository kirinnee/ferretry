/**
 * The transcript proves an open shell call, but Ferrets journals every resume message.
 * GAP: there is no turn-only resume field. Only a plain program name is delivered; arguments,
 * paths, scripts and multiline bodies never leave this reader for a resume or its journal.
 */
export interface CutCommand {
  readonly program: string;
}

/** Recognition bound for a plain program name, including any suffix. */
export const CUT_COMMAND_SHOWN = 64;

/** Shell syntax, paths, assignments and an overlong word are not a plain program name. */
export function cutProgram(command: string): CutCommand | undefined {
  const program = command.trimStart().match(/^([A-Za-z][A-Za-z0-9._+-]*)(?:\s|$)/u)?.[1];
  return program !== undefined && program.length <= CUT_COMMAND_SHOWN ? { program } : undefined;
}

export function cutCommandNote(cut: CutCommand, mode: 'auto' | 'interactive'): string {
  const fact = `A shell call to ${cut.program} was open when your terminal ended, so it may have been cut off. Its arguments are omitted.`;
  return mode === 'interactive'
    ? fact
    : `${fact}\nBefore you run it again, check what it already changed (files, git state, services) and run only what is left.`;
}
