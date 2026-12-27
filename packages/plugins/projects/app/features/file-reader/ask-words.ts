/**
 * THE WORDS "ASK A FERRET ABOUT THIS" PUTS IN A MESSAGE BOX, and how they get there. Nothing is ever SENT: the words land in
 * the chosen ferret's box (through Conversation's `conversation.keep-words`) or in New ferret's "what to do" box, where the person edits them and presses send themselves.
 */
import { toBlockquote } from '@ferretry/app';

/** The path (and marked lines) on one line, then the marked or selected text as `> ` lines, then room to write. */
export const askWords = (about: {
  readonly path: string;
  readonly text: string;
  readonly selection?: { readonly line: number; readonly endLine?: number };
}): string => {
  // Plain words, not an `@file` token: a ferret's folder may not be the project's, so a path relative to the project is only a name here.
  const lines =
    about.selection === undefined
      ? ''
      : `:${String(about.selection.line)}${about.selection.endLine === undefined ? '' : `-${String(about.selection.endLine)}`}`;
  const where = `${about.path}${lines}`;
  const quote = toBlockquote(about.text);
  return quote === '' ? `${where}\n\n` : `${where}\n\n${quote}\n\n`;
};
