/**
 * WHAT THE OWNER DECIDED ON A PLAN OR A DESIGN, as their own side of the chat says it. The ferret is told a sentence of the Board's, with the
 * next step and its command in it; none of that is the owner's word. A person reads what they DID, and what they typed with it.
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
  `^The owner (?<did>approved|parked|put|does not decide on|wants changes to|wrote (?:a comment|[0-9]+ comments) on) ${THING}(?: \\(version [0-9]+\\))?`,
  'u',
);
/** What the Board adds behind the words of a "change it": the next step of the ferret. */
const NEXT = {
  spec: ' Write a new version.',
  design: ' Find out what that needs, then hand over a new version (',
} as const;

/** The words typed beside a yes or a "Not now": the Board quotes them, last. */
const quotedAtEnd = (text: string): string => {
  const lines = text.trimEnd().split('\n');
  const from = lines.findLastIndex(line => !line.startsWith('> ') && line !== '>') + 1;
  return lines
    .slice(from)
    .map(line => line.slice(2))
    .join('\n')
    .trim();
};

/** The words of a "change it": they stand between the head and what the Board adds. */
const changeWords = (rest: string, next: string): string => {
  if (!rest.startsWith(': ')) return '';
  const end = rest.lastIndexOf(next);
  return end < 0 ? '' : rest.slice(2, end).trim();
};

/** "You approved the plan of &F1", with the words typed beside it under it. `undefined`: no decision this knows. */
export function decidedLine(record: LedgerSendRecord | undefined): string | undefined {
  if (record === undefined || !isToldLine(record) || !record.sendId.startsWith('tell:board:')) return undefined;
  const text = record.message.trim();
  const match = HEAD.exec(text);
  const { did, what, task } = match?.groups ?? {};
  if (match === null || did === undefined || task === undefined) return undefined;
  const thing = what === undefined ? task : `the ${what === 'spec' ? 'plan' : what} of ${task}`;
  if (did === 'wants changes to') {
    const words = changeWords(text.slice(match[0].length), what === 'design' ? NEXT.design : NEXT.spec);
    return `You asked for changes to ${thing}${words === '' ? '' : `:\n\n${words}`}`;
  }
  const said =
    did === 'approved'
      ? `You approved ${thing}`
      : did === 'does not decide on'
        ? `You did not decide on ${thing}`
        : did.startsWith('wrote')
          ? `You ${did} ${thing}`
          : `You put ${thing} aside for now`;
  const words = quotedAtEnd(text);
  return words === '' ? said : `${said}:\n\n${words}`;
}
