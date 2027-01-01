/**
 * WHAT THE OWNER DECIDED OR WROTE, as their own side of the chat says it. A ferret is told a sentence a part of Ferretry worded, with the next
 * step and its command in it; none of that is the owner's word. A person reads what they DID, and every word they typed with it.
 *
 * WHOSE LINE IT IS comes from the id of the send, never from its words: Asks sends what another part tells a ferret for the owner under
 * `tell:<part>:<id>`. A sentence like these that a person typed keeps its own id and is drawn as they typed it.
 */
import type { LedgerSendRecord } from './send-ledger.ts';

/** A line a part of Ferretry worded itself and sent for the owner. */
export const isToldLine = (record: LedgerSendRecord): boolean =>
  record.from === undefined && record.sendId.startsWith('tell:');

const THING = '(?:the (?<what>spec|design) of )?(?<task>&[A-Z][1-9][0-9]*)';
const HEAD = new RegExp(
  `^The owner (?<did>approved|said not now to|parked|put|does not decide on|wants changes to|wrote (?:a comment|[0-9]+ comments) on) ${THING}(?: \\(version [0-9]+\\))?`,
  'u',
);
/** What the Board adds behind the words of a "change it": the next step of the ferret. */
const NEXT = {
  spec: ' Write a new version.',
  design: ' Find out what that needs, then hand over a new version (',
} as const;
/** A line that waited for its ferret may end with these two: it was too long to be kept, and comments came meanwhile. */
const CUT = /\n\(cut here: all their words stand on the task: [^\n]*\)$/u;
const JOINED = /\nThe owner also wrote comments on (?<design>the design of &[A-Z][1-9][0-9]*): [^\n]*$/u;
/** The words typed beside a yes or a "Not now", quoted: the last such block, whatever stands behind it. */
const NOTE = /^[\s\S]* They wrote (?:something with the yes: [^\n]*|with it:)\n(?<quoted>>[^\n]*(?:\n>[^\n]*)*)/u;
/** The comments that came with an answer, and the line for the ferret that ends every list of them. */
const COMMENTS = / They wrote (?<count>a comment|[0-9]+ comments) on its pages\.[^\n]*(?:\n|$)/u;
const FOOT = /(?:^|\n)(?:Read them whole: [^\n]*\. )?Answer each one: fy task comments [^\n]*/u;

const paragraphs = (...each: readonly string[]): string => each.filter(text => text !== '').join('\n\n');
const headed = (head: string, under: string): string => (under === '' ? head : paragraphs(`${head}:`, under));

const noteOf = (text: string): string =>
  (NOTE.exec(text)?.groups?.quoted ?? '')
    .split('\n')
    .map(line => line.slice(2))
    .join('\n')
    .trim();

/** The comments as the Board lists them, up to the line for the ferret; all there is when that line was cut off. */
const listOf = (text: string): string => (text.split(FOOT)[0] ?? '').trim();

/** The words of a "change it": between the head and what the Board adds. That was cut off with a long line (`cut`): then all there is is theirs. */
const changeOf = (rest: string, next: string, cut: boolean): string => {
  if (!rest.startsWith(': ')) return '';
  const end = cut ? -1 : rest.lastIndexOf(next);
  return rest.slice(2, end < 0 ? undefined : end).trim();
};

const boardLine = (message: string): string | undefined => {
  const joined = JOINED.exec(message);
  const whole = joined === null ? message : message.slice(0, joined.index);
  const text = whole.replace(CUT, '…');
  const match = HEAD.exec(text);
  const { did, what, task } = match?.groups ?? {};
  if (match === null || did === undefined || task === undefined) return undefined;
  const thing = what === undefined ? task : `the ${what === 'spec' ? 'plan' : what} of ${task}`;
  const rest = text.slice(match[0].length);
  const more = joined === null ? '' : `You also wrote comments on ${joined.groups?.design ?? ''}`;
  if (did.startsWith('wrote'))
    return paragraphs(headed(`You ${did} ${thing}`, listOf(rest.slice(rest.indexOf('\n') + 1))), more);
  const comments = COMMENTS.exec(rest);
  const listed =
    comments === null
      ? ''
      : headed(
          `You wrote ${comments.groups?.count ?? ''} on its pages`,
          listOf(rest.slice(comments.index + comments[0].length)),
        );
  const said =
    did === 'wants changes to'
      ? headed(
          `You asked for changes to ${thing}`,
          changeOf(
            rest.slice(0, comments?.index),
            what === 'design' ? NEXT.design : NEXT.spec,
            comments === null && text !== whole,
          ),
        )
      : headed(
          did === 'approved'
            ? `You approved ${thing}`
            : did === 'does not decide on'
              ? `You did not decide on ${thing}`
              : did === 'said not now to'
                ? `You said not now to ${thing}`
                : `You put ${thing} aside for now`,
          noteOf(rest),
        );
  return paragraphs(said, listed, more);
};

/** The words typed as the answer to a GitHub question of a ferret; an answer with no words is Ferretry's quiet line. */
const GITHUB =
  /^The person (?<did>said no|gave no plain yes) to your question (?<ask>\^[A-Z]?[0-9]+) [\s\S]*? They said: “(?<words>[\s\S]*)”(?: Do what they ask, [^”]*)?$/u;
const githubLine = (message: string): string | undefined => {
  const { did, ask, words } = GITHUB.exec(message)?.groups ?? {};
  if (ask === undefined || words === undefined) return undefined;
  return headed(did === 'said no' ? `You said no to ${ask}` : `You answered ${ask}`, words.trim());
};

/** "You approved the plan of &F1", with every word typed beside it under it. `undefined`: nothing of the owner's that this knows. */
export function decidedLine(record: LedgerSendRecord | undefined): string | undefined {
  if (record === undefined || !isToldLine(record)) return undefined;
  const text = record.message.trim();
  if (record.sendId.startsWith('tell:board:')) return boardLine(text);
  return record.sendId.startsWith('tell:git-accounts:gh-ask-') ? githubLine(text) : undefined;
}

/** What held a task back although the owner said yes to its design. It is no word of theirs, and news for them: a quiet line under theirs, never in it. */
export const heldBack = (record: LedgerSendRecord): string | undefined =>
  record.sendId.startsWith('tell:board:')
    ? /^The owner approved the design of &\S+ \(version [0-9]+\), but (?<held>&\S+ could not go on by itself: [\s\S]*?) Settle that, then go on\./u.exec(
        record.message,
      )?.groups?.held
    : undefined;
