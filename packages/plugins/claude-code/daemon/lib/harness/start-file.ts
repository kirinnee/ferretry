/**
 * OUR PARTS IN CLAUDE'S START FILES. Claude names a file for each start hook (`CLAUDE_ENV_FILE`,
 * `session-env/<conversation>/sessionstart-hook-<n>.sh`), reads all of them as ONE text at the first command after a start and hands
 * that text to the shell of every command as one argument. Linux takes 128 KiB in one argument. Claude 2.1.353 and later empty the
 * file before each run of the hook; older ones (seen: 2.1.317, 2.1.327) do not, so a hook that only appends makes it longer at every
 * start and every compaction, until no command of that conversation starts any more.
 *
 * So a hook REPLACES its part ({@link ownPartScript}): the part stands between two lines of ours, what stood between them goes, what
 * anybody else wrote stays, and the new text is written beside the file and moved over it, so a reader finds the old or the new one.
 * And before every start the daemon takes our parts out ({@link withoutOwnParts}), also those of the hooks that had no such lines: a
 * part is known by its whole text, word for word, so nothing that is not ours is ever cut.
 */
import { createHash } from 'node:crypto';

type OwnPart = 'own-kill' | 'project-tools';
/** A command that does nothing, not a comment: it reads the same in every shell and in every way of reading a file. */
const begin = (part: OwnPart): string => `: ferretry ${part} begin`;
const end = (part: OwnPart): string => `: ferretry ${part} end`;
const PARTS: readonly OwnPart[] = ['own-kill', 'project-tools'];

/**
 * The shell lines (POSIX `sh`, inside the hook's own subshell) that put `body`'s output into the file Claude names, in the place of the
 * part that was there. The name beside it ends in no way Claude reads as a start file. When anything fails the old file stands.
 * `also`: one more `sed` range that goes, for a part of an earlier hook that is known by its first and last line.
 */
export const ownPartScript = (part: OwnPart, body: readonly string[], also?: string): readonly string[] => [
  `f=$CLAUDE_ENV_FILE; t=$f.ferretry-$$; trap 'rm -f "$t"' EXIT`,
  '[ ! -f "$f" ] || cp -p "$f" "$t" || exit 0',
  `{ [ ! -f "$f" ] || sed -e '/^${begin(part)}$/,/^${end(part)}$/d'${also === undefined ? '' : ` -e '${also}'`} "$f" || exit 0`,
  // A last line of somebody else without its line break must not run into ours.
  '[ ! -s "$f" ] || [ -z "$(tail -c 1 "$f")" ] || echo',
  `echo '${begin(part)}'`,
  ...body,
  `echo '${end(part)}'; } > "$t" && mv -f "$t" "$f"`,
];

/** The lines of a part that hold a folder, which differs from computer to computer: compared without it. */
const COMMAND_LINE = /^function (pkill|killall) \{ '.*\/\1' "\$@"; \}$/u;
const FOLDER_LINE = /^(_fy_own_(?:dir|look|tools_home|tools_kept))='.*'$/u;
const withoutFolder = (line: string): string =>
  line.replace(COMMAND_LINE, 'function $1 { … }').replace(FOLDER_LINE, '$1=…');

/**
 * Every wording the two hooks have appended WITHOUT the two lines round it (up to version 69.28): how many lines, and
 * the SHA-256 of them without the folders. The list is closed: a part written since then stands between its two lines.
 */
const FORMER: readonly (readonly [lines: number, sha256: string])[] = [
  [246, 'd2dbb574f7e95f231ed7c635a75c62a1d6c5b0004cfb28018cfbdaf59626a45f'],
  [237, '2a937c0fe01f66510d3077723abfd1517d7cc1b23c3829ecb7f4604839ff0f60'],
  [89, '1a1ada797f8377d642daf99f4554de6c2b5a86e333d1b0a122dd7af0f246ad91'],
  [88, '628d9898d292b523d42cb3f695b227e3fd7b32e5e162691b7c421f409aef7337'],
  [84, 'b382357c86915ff8d9669a4a7f138557721ced76dbc7273f1c6e0669989394c5'],
  [77, '3325062d4564205e2159cc677f49de21b973657d4431668a9b2dcfa09299f006'],
  [37, '42a6d8634dda0f17958d0715bc1d214edfd56fd8d1a1fb285d59db50456ffec3'],
  [37, '4abd41c444148a4f7db0b693536aa8a651502509e0bb4342df77bf092516b9f8'],
  [24, 'a970531184b9a77a749fcceb7cedf2aa472b8a253de5c7da3e1bed353b7b4815'],
  [17, 'f36cee253ae7e74146f1f26699df0b1bacffccb9205986409c299e678833355c'],
  [17, '85d83ae084f6621fe063895f1741388a3c6895d8b4bb33e5bee1a4af78846fda'],
  [2, '7c7edc889d16f1389a3738107f90e92646d312acd3ab4e1efc84f09bf46e4e2e'],
];
/** The first line of every one of them: only there is a text compared. */
const FORMER_FIRST = new Set(['function pkill { … }', '_fy_own_tools_home=…']);

/** How many lines from `at` on are one of our parts; 0 when the text there is not ours. */
function ownLines(lines: readonly string[], at: number): number {
  const first = lines[at] ?? '';
  const part = PARTS.find(name => first === begin(name));
  // A part whose last line is missing is left alone: where it ends is not known.
  if (part !== undefined) return Math.max(lines.indexOf(end(part), at) + 1 - at, 0);
  if (!FORMER_FIRST.has(withoutFolder(first))) return 0;
  for (const [count, sha256] of FORMER) {
    const text = lines
      .slice(at, at + count)
      .map(withoutFolder)
      .join('\n');
    if (createHash('sha256').update(text).digest('hex') === sha256) return count;
  }
  return 0;
}

/** A start file's text with every whole part of ours taken out and every other line as it was. */
export function withoutOwnParts(text: string): string {
  const lines = text.split('\n');
  const kept: string[] = [];
  for (let at = 0; at < lines.length; ) {
    const ours = ownLines(lines, at);
    if (ours === 0) kept.push(lines[at] ?? '');
    at += Math.max(ours, 1);
  }
  return kept.join('\n');
}
