/**
 * WHAT HAPPENS TO A COMMENT ON A DESIGN (pure): each act gives the comment as it is after it, or the sentence that says why not.
 *
 * What the owner writes waits as ONE unsent say at the end. Their words reach the ferret only by a send; the ferret answers what was sent; the
 * owner alone settles.
 */
import { clipAtWord } from '@ferretry/core-asks/contract/v2';
import {
  DESIGN_COMMENT_LIMITS,
  type DesignComment,
  type DesignCommentRequest,
  type DesignCommentSay,
  type DesignCommentWriteRequest,
  type DesignUnsent,
} from '../../../contract/index.ts';

export interface CommentAct {
  readonly words: string;
  readonly at: string;
}

const unsent = (say: DesignCommentSay | undefined): boolean => say !== undefined && !say.sent;
/** What was sent and what was answered: all a ferret ever sees. */
export const sentSays = (comment: DesignComment): readonly DesignCommentSay[] => comment.says.filter(say => say.sent);
export const waitsToBeSent = (comment: DesignComment): boolean => unsent(comment.says.at(-1));

/** The state its sent words give it: the owner's last word is open, the ferret's is answered. */
const stateOf = (says: readonly DesignCommentSay[]): DesignComment['state'] => {
  const last = says.findLast(say => say.sent);
  return last === undefined ? 'draft' : last.by === 'owner' ? 'open' : 'answered';
};

export const newComment = (
  number: number,
  version: number,
  { words, ...place }: DesignCommentRequest,
  at: string,
): DesignComment => ({ number, ...place, version, says: [{ by: 'owner', words, at, sent: false }], state: 'draft' });

/** Writes back, or puts other words in the place of what was not sent yet. A settled comment is taken up again. */
export const writeBack = (comment: DesignComment, { words, at }: CommentAct): DesignComment => {
  const kept = waitsToBeSent(comment) ? comment.says.slice(0, -1) : comment.says;
  return { ...comment, says: [...kept, { by: 'owner', words, at, sent: false }], state: stateOf(kept) };
};

/** Takes away what was not sent; `undefined`: nothing of the comment is left. */
export const dropUnsent = (comment: DesignComment): DesignComment | undefined => {
  const says = comment.says.slice(0, -1);
  return says.length === 0 ? undefined : { ...comment, says };
};

const unsentOf = (comment: DesignComment): DesignCommentSay | undefined => {
  const last = comment.says.at(-1);
  return unsent(last) ? last : undefined;
};
/** The owner's last word is these very words, sent or not: there is nothing more to do. */
const saidLast = (comment: DesignComment, words: string): boolean => {
  const last = comment.says.at(-1);
  return comment.state !== 'settled' && last?.by === 'owner' && last.words === words;
};
const OTHERS = 'something else waits here now, written in another window: nothing was changed';
const SENT = 'these words were sent already, from another window: nothing was changed';
const GONE = 'what waited here was sent or taken away in another window: nothing was changed';

/**
 * Whether a window may put words into this comment: only over what it SHOWS as unsent. `done`: the same words stand there already (a request that
 * came twice).
 */
export const mayWrite = (
  comment: DesignComment,
  { words, unsent: shown }: DesignCommentWriteRequest,
): 'go' | 'done' | { readonly refused: string } => {
  if (saidLast(comment, words)) return 'done';
  const now = unsentOf(comment);
  if (now === undefined) return shown === null ? 'go' : { refused: GONE };
  return now.words === shown?.words && now.at === shown.at ? 'go' : { refused: OTHERS };
};

/**
 * Whether a window may take away what it shows as unsent. `done`: it is gone already. Words that were SENT meanwhile are never "done", also when they
 * were answered since: the ferret has read them.
 */
export const mayDrop = (comment: DesignComment, shown: DesignUnsent): 'go' | 'done' | { readonly refused: string } => {
  const now = unsentOf(comment);
  if (now === undefined) {
    const wasSent = comment.says.some(say => say.by === 'owner' && say.words === shown.words);
    return wasSent ? { refused: SENT } : 'done';
  }
  return now.words === shown.words && now.at === shown.at ? 'go' : { refused: OTHERS };
};

export const send = (comment: DesignComment, at: string): DesignComment => ({
  ...comment,
  says: comment.says.map(say => (say.sent ? say : { ...say, sent: true, at })),
  state: 'open',
});

/** The ferret's answer stands before words the owner is still writing: those were not sent, so the answer is not about them. */
export const answer = (comment: DesignComment, { words, at }: CommentAct, version: number): DesignComment => {
  const said: DesignCommentSay = { by: 'ferret', words, at, sent: true, version };
  const says = [...sentSays(comment), said];
  return { ...comment, says: [...says, ...comment.says.filter(say => !say.sent)], state: 'answered' };
};

export const settle = (comment: DesignComment): DesignComment => ({ ...comment, state: 'settled' });

const bytesOf = (comment: DesignComment): number => new TextEncoder().encode(JSON.stringify(comment)).byteLength;

/**
 * Why this comment cannot be kept beside the others as it is now; `undefined`: it can. Asked before every write that adds words, because all of them
 * are read at every look: what is stored must always be small enough to be read.
 */
export const tooMuch = (all: readonly DesignComment[], comment: DesignComment): string | undefined => {
  const { says, bytes, allBytes } = DESIGN_COMMENT_LIMITS;
  const size = bytesOf(comment);
  if (comment.says.length > says || size > bytes)
    return `comment ${String(comment.number)} is full (${String(says)} messages or ${String(bytes / 1024)} KB with everything said to it): write a new one, or say it in the chat`;
  const others = all.reduce((sum, each) => (each.number === comment.number ? sum : sum + bytesOf(each)), 0);
  return others + size > allBytes
    ? `the comments on this design are full (${String(allBytes / 1024 / 1024)} MB in all): say it in the chat`
    : undefined;
};

/** After the owner's yes: what the ferret answered and the owner said nothing more to is settled. */
export const settledByYes = (comment: DesignComment): boolean =>
  comment.state === 'answered' && !waitsToBeSent(comment);

/** As a ferret sees it: `undefined` for one that was never sent. */
export const forFerret = (comment: DesignComment): DesignComment | undefined => {
  const says = sentSays(comment);
  return says.length === 0 ? undefined : { ...comment, says: [...says] };
};

const WORDS_ROOM = 900;
const QUOTE_ROOM = 160;
/** Words that fit stay as they were written, line breaks and all; longer ones end at a word. */
const cut = (text: string, room: number): string => (text.length <= room ? text : clipAtWord(text, room));

/** The last line, which says how to read and to answer, always has its place. */
const FOOT_ROOM = 220;

/**
 * The comments as one message to the task's ferret, at most `room` long: where each stands, the marked words, and what the owner says. What does not
 * fit is read with the command.
 */
export const commentLines = (id: string, comments: readonly DesignComment[], within: number): string => {
  const read = `fy task comments ${id}`;
  const lines: string[] = [];
  let room = within - FOOT_ROOM;
  let whole = true;
  for (const comment of comments) {
    const words = comment.says.findLast(say => say.by === 'owner')?.words ?? '';
    const at = comment.quote === undefined ? '' : `, at “${cut(comment.quote.replaceAll(/\s+/gu, ' '), QUOTE_ROOM)}”`;
    const line = `${String(comment.number)}. &${id}/${comment.page}${at}: ${cut(words, WORDS_ROOM)}`;
    if (words.length > WORDS_ROOM) whole = false;
    if (line.length + 1 > room) {
      const left = comments.length - lines.length;
      if (lines.length > 0) lines.push(`and ${String(left)} more`);
      whole = false;
      break;
    }
    room -= line.length + 1;
    lines.push(line);
  }
  const first = comments[0]?.number ?? 1;
  return [
    ...lines,
    `${whole ? '' : `Read them whole: ${read}. `}Answer each one: ${read} --answer ${String(first)} "what you did or why not".`,
  ].join('\n');
};
