import type { MapText } from './words.ts';

/** Claude Code hands on at most 10,000 letters of what one hook prints; more is put into a file nobody reads. */
export const PART_LETTERS = 9_000;
/** As many commands stand in the hook. What no part has room for is named in the first line of the first one. */
export const PARTS_AT_MOST = 5;

const GO_ON = 'Go on with your work. Open one thing by its id only when you work on it or are about to write about it.';

const missingEnd = (missing: readonly string[], binary: string): string =>
  `${missing.join(' ')} This map is NOT complete: run \`${binary} map\` again before you rely on it.`;

/**
 * Who may say "complete": only a map that is one part, for one part cannot know whether the other ones came. In parts the sentence holds under the
 * condition the reader sees for itself.
 */
const endOf = (missing: readonly string[], part: number, parts: number, binary: string): string => {
  if (missing.length > 0) return missingEnd(missing, binary);
  if (parts === 1) return `This map is complete. ${GO_ON}`;
  return `This is part ${part} of ${parts}. You hold parts 1 to ${parts} of this build? Then the map is complete: ${GO_ON[0]?.toLowerCase()}${GO_ON.slice(1)} One is not there? Then it is NOT complete: run \`${binary} map\`.`;
};

/** Room for the head, the end and the sentence about what has no room. */
const FRAME_LETTERS = 900;

/**
 * The map in parts by SIZE: whole lines, as they stand, each part as full as it gets. `letters` and `most` are the hook's; a person or a ferret that
 * types the command has the same parts and as many as it takes.
 */
export function partsOf(
  text: MapText,
  binary: string,
  {
    letters = PART_LETTERS,
    most = Number.POSITIVE_INFINITY,
  }: { readonly letters?: number; readonly most?: number } = {},
): readonly string[] {
  const room = letters - FRAME_LETTERS;
  const pages: string[][] = [[]];
  let used = 0;
  for (const line of text.lines) {
    const size = line.length + 1;
    if (used > 0 && used + size > room) {
      pages.push([]);
      used = 0;
    }
    (pages.at(-1) as string[]).push(line);
    used += size;
  }
  const shown = pages.slice(0, most);
  const left = pages.slice(most).flat().length;
  const missing =
    left === 0
      ? text.missing
      : [`${left} of ${text.lines.length} lines are not here, they have no room.`, ...text.missing];
  return shown.map((lines, at) =>
    [
      // The first line is what surely reaches the ferret: what is not here is said there, not at the end.
      ...(at === 0 && left > 0 ? [missingEnd(missing, binary)] : []),
      shown.length === 1 ? text.head : `${text.head} Part ${at + 1} of ${shown.length}.`,
      ...lines,
      endOf(missing, at + 1, shown.length, binary),
    ].join('\n'),
  );
}
