/** How this program was started, and what the short name finds in this terminal. */
export interface StartedAs {
  /** The first word of the command line: `fy` when the terminal found it, a path when a path was given (as the installer does). */
  readonly typed: string;
  /** This program's own file. */
  readonly program: string;
  /** Where the terminal finds the short name now. */
  readonly found: string | undefined;
}

/**
 * The command a person can type in THIS terminal: the short name when it is what started this program, or finds the same file, else
 * the program's own full path.
 *
 * Right after the first install the terminal does not know the new folder yet, so "run fy pair" answered "command not found", or
 * started an older program that stood on the PATH. A run from source has no program of that name; it keeps the short name.
 */
export function typedCommand(name: string, { typed, program, found }: StartedAs): string {
  if (program.slice(program.lastIndexOf('/') + 1) !== name) return name;
  if (found !== undefined && (typed === name || found === typed || found === program)) return name;
  return /^[A-Za-z0-9_./-]+$/u.test(program) ? program : `'${program.replaceAll("'", "'\\''")}'`;
}
