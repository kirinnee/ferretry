/**
 * Words the owner reads in the first line of an item, whole or not at all. A cut with "…" in the middle of a sentence says a thing that was never
 * written: when a name is too long for the line it is left out and the sentence says "this task" instead, and the full name stands in the title and the tabs.
 */
import { asWritten } from '../../../contract/index.ts';

const oneLine = (text: string): string => text.replaceAll(/\s+/gu, ' ').trim();

/** `“name”` when the whole name fits in `room` letters; nothing when it is empty or does not. */
export const wholeName = (text: string, room: number): string | undefined => {
  const line = oneLine(text);
  return line === '' || line.length > room ? undefined : `“${line}”`;
};

/**
 * Somebody's own words under a paragraph, whole, one line each with "> " in front (the page puts such lines under More by themselves). Words that
 * do not fit in `room` letters, written out, or no words, give nothing: the whole text stands in a tab, never a part of it here.
 */
export const quotedWhole = (text: string, room: number): readonly string[] => {
  const lines = text
    .split(/\r\n|\r|\n/u)
    .map(oneLine)
    .filter(line => line !== '')
    .map(line => `> ${asWritten(line)}`);
  // The room is measured on the lines as they are written, with their signs and marks: a raise over its limit is refused, and the question never comes.
  return lines.join('\n').length > room ? [] : lines;
};
