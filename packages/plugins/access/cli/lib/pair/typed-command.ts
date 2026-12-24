/**
 * The command a person can type in THIS terminal: the short name when it is found there, else the program's own full path.
 *
 * Right after the first install the terminal does not know the new folder yet, so "run fy pair" answered "command not found".
 * A run from source has no program of that name; it keeps the short name.
 */
export function typedCommand(name: string, which: (command: string) => string | undefined, program: string): string {
  if (which(name) !== undefined) return name;
  if (program.slice(program.lastIndexOf('/') + 1) !== name) return name;
  return /^[A-Za-z0-9_./-]+$/u.test(program) ? program : `'${program.replaceAll("'", "'\\''")}'`;
}
