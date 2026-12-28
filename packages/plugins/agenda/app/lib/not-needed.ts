/**
 * NOT NEEDED CLOSES AT THE PRESS (owner, 27 Dec 2026: "or just dont ask at all -- not needed == dismissed"). No question comes before it; one line
 * after it says "Closed as not needed" with an Undo, at the foot of the item that is open (its arrows stay free), for some seconds, wherever the person is by then: over the next item, a list, or the chat
 * (the page's own lines, `pageLines`). Until those seconds are over the closing waits on this device, so an Undo leaves no trace with the
 * ferret. Whoever leaves the page before that has closed it: it is sent at once.
 */

import type { AgendaOutboxEntry } from '../features/outbox/agenda-outbox.ts';
import type { AskRow } from '../../contract/index.ts';
import { type PageLineAbout, pageLines } from '../shell.ts';
import type { AgendaRuntime } from './agenda-runtime.ts';
import { CLOSED_LINE, NOT_SURE, refusedLine } from './answer-words.ts';
import type { AnswerBody } from './ask-answer.ts';
import type { PostedAnswer } from './ask-answers.ts';
import { plainTitle } from './ask-view.ts';

/** How long the line with its Undo stands. */
export const UNDO_MS = 8_000;
/** The closing waits a little longer than its line stands, so an Undo pressed at the last moment is still one. */
const HOLD_MS = UNDO_MS + 1_000;

const wordsOf = (failure: unknown): string =>
  failure instanceof Error && failure.message !== '' ? failure.message : 'The machine did not take that.';

/** What the last such line is about. */
let last: PageLineAbout | undefined;

/** Closes one item as not needed and says so. Done when it is on this device, like every answer. */
export const postNotNeeded = async (
  runtime: AgendaRuntime,
  row: AskRow,
  body: AnswerBody,
  drafts?: AgendaOutboxEntry['drafts'],
): Promise<PostedAnswer> => {
  const daemon = runtime.connection.daemonId;
  const title = plainTitle(row.title);
  const about = { daemon, act: `agenda-not-needed:${row.id}` };
  const posted = await runtime.answers.post(daemon, row, { route: 'act', body }, drafts, HOLD_MS);
  const { undo } = posted;
  if (undo !== undefined) {
    // It went (its time was over, or the page was hidden): an Undo that can no longer be one is not left standing.
    const stop = undo.subscribe(() => {
      if (undo.open()) return;
      stop();
      pageLines.drop(about);
    });
    const press = (): void => {
      stop();
      undo.run().then(
        () =>
          pageLines.say(about, {
            kind: 'answer',
            says: 'Undone. It is back in your list.',
            at: 'foot',
            leavesAfterMs: UNDO_MS,
          }),
        (failure: unknown) =>
          pageLines.say(about, { kind: 'refused', says: `Could not undo “${title}”: ${wordsOf(failure)}` }),
      );
    };
    // ONE line: the one of an item closed just before goes, or nobody could tell whose Undo is whose.
    if (last !== undefined) pageLines.drop(last);
    last = about;
    pageLines.say(about, {
      kind: 'answer',
      says: CLOSED_LINE,
      at: 'foot',
      leavesAfterMs: UNDO_MS,
      press: { label: 'Undo', run: press },
    });
  }
  posted.outcome.then(
    outcome => {
      if (outcome === 'maybe') pageLines.say(about, { kind: 'refused', says: refusedLine(title, NOT_SURE) });
      else if (undo === undefined) pageLines.say(about, { kind: 'answer', says: CLOSED_LINE });
    },
    // A page that waited (this browser keeps nothing) says the refusal itself.
    (failure: unknown) => {
      if (posted.kept) pageLines.say(about, { kind: 'refused', says: refusedLine(title, wordsOf(failure)) });
    },
  );
  return posted;
};
