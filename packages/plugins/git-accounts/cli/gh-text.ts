/**
 * `gh pr create --body-file notes.md`: the text of a file, read HERE, by the ferret's own process with the ferret's own rights, and sent as
 * the text it is. The daemon opens no file a ferret names, so naming one gives the ferret nothing it could not read itself.
 */
import { MAX_GH_ARG_LENGTH } from '../contract/index.ts';

export interface TextPorts {
  /** The file to read, when the ferret may send it: a regular one, in its own checkout or a temp folder. Absent: the home folder is not known. */
  readonly ownFile: ((path: string) => Promise<string | undefined>) | undefined;
  /** At most `limit` bytes of a file, or of standard input for `-`. */
  readonly readText: (path: string, limit: number) => Promise<string>;
}

/** The commands with a text, and the flag that takes it. In the others `-F` is a field, or nothing. */
const TEXT_FLAG: Readonly<Record<string, string>> = { pr: '--body', issue: '--body', release: '--notes' };
/** UTF-8 spends at most three bytes on one of GitHub's characters (a pair of them is four). */
const MAX_BYTES = MAX_GH_ARG_LENGTH * 3;

/** The argv with every file's text in place of its name, or the sentence that says why not. */
export async function withFileTexts(
  argv: readonly string[],
  cwd: string,
  ports: TextPorts,
): Promise<{ readonly argv: readonly string[] } | { readonly refused: string }> {
  const flag = Object.hasOwn(TEXT_FLAG, argv[0] ?? '') ? TEXT_FLAG[argv[0] as string] : undefined;
  if (flag === undefined) return { argv };
  const names = ['-F', `${flag}-file`];
  const out: string[] = [];
  for (let at = 0; at < argv.length; at++) {
    const arg = argv[at] as string;
    const inline = arg.startsWith(`${flag}-file=`) ? arg.slice(flag.length + '-file='.length) : undefined;
    if (inline === undefined && !names.includes(arg)) {
      out.push(arg);
      continue;
    }
    const file = inline ?? argv[++at];
    if (file === undefined || file === '') return { refused: `${flag}-file needs a file, or - for standard input.` };
    if (file !== '-' && ports.ownFile === undefined)
      return {
        refused: `${flag}-file: HOME is not set here, so fy cannot tell this repository from a home folder. Set HOME, or use -.`,
      };
    const path = file === '-' ? file : await ports.ownFile?.(file.startsWith('/') ? file : `${cwd}/${file}`);
    if (path === undefined)
      return {
        refused: `${flag}-file: ${file} is no file of this repository or the temp folder, or a link. Write the text there, or use -.`,
      };
    const text = await ports.readText(path, MAX_BYTES + 1).catch(() => undefined);
    if (text === undefined) return { refused: `${flag}-file: there is no readable file ${file}.` };
    if (text.length > MAX_GH_ARG_LENGTH)
      return {
        refused: `${flag}-file: ${file} is longer than the ${String(MAX_GH_ARG_LENGTH)} characters GitHub takes.`,
      };
    // One word: whatever the text begins with, it is never taken for a flag.
    out.push(`${flag}=${text}`);
  }
  return { argv: out };
}
