/**
 * THE WORDS "ASK A FERRET ABOUT THIS" PUTS IN A MESSAGE BOX, and how they get there. Nothing is ever SENT: the words land in
 * the chosen ferret's box (or in New ferret's "what to do" box), where the person edits them and presses send themselves.
 */
import { composerQuoteTarget, daemonFerretScope, toBlockquote } from '@ferretry/app';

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

/** How long the chat page may take to draw its box before the words are given up on. */
const WAIT_MS = 20_000;
const STEP_MS = 200;

/**
 * Puts `words` in the message box of `ferret`, once that box is drawn: the chat opens a moment after the press, so the box is
 * asked for until it is there (or the time is up, and nothing happens: the person has the words on their clipboard).
 * The words go AFTER what the box already holds, never over it. Never sends.
 */
export function putWordsInBox(daemonId: string, ferret: string, words: string): void {
  const scope = daemonFerretScope({ daemonId }, ferret);
  const started = Date.now();
  const attempt = (): void => {
    const target = composerQuoteTarget(scope);
    if (target !== null) {
      const held = target.draft();
      target.replaceDraft(held.trim() === '' ? words : `${held.replace(/\s*$/u, '')}\n\n${words}`, {
        note: 'Put here from the project’s files; nothing is sent.',
      });
      return;
    }
    if (Date.now() - started < WAIT_MS) setTimeout(attempt, STEP_MS);
  };
  attempt();
}
