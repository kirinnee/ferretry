/**
 * WHICH USER ROWS ARE NOT THE PERSON'S OWN WORDS. A row of kind `user` is anything typed INTO the ferret: the person's message, but also
 * Ferretry's own notices (`[attention check] …` about two seconds after a turn, `[board] …`), a hand-off pointer ("Read the queued message
 * file …" for another ferret's long message), another ferret's message, and the machine's `[cut after: …]` note on its own. A call's rows
 * come without the send that would say whose they are (`follow-ferret.ts`), so the voice tells them apart by their wording, and only
 * a row that is NOT one of these begins a new turn for the voice and stops the answer being said (owner 2026-12-24: "the moment our
 * voice runs, it SHOULD interrupt"; castiel 2026-12-26: a notice during the answer must not). In doubt it is the person's: the person's
 * own spoken message already stops the answer by the sent turn (`barge-confirm.ts`).
 *
 * READ-ONLY COPY of Conversation's `openedByFerretry` and `ownerPartOf` (`conversation/daemon/turns/lib/owner-words.ts`): a plugin contract
 * does not import another plugin's daemon, so the wording is matched here, as `cleanup/plumbing.ts` does for the pointers.
 */
import { parseFerretryNotice, parseHandoffPointer, parsePeerEnvelope } from './cleanup/plumbing.ts';

const firstLine = (text: string): string => text.trimStart().split('\n', 1)[0] ?? '';

/** The first lines that mark a message as Ferretry's own (a notice, an agenda answer it relays, a task brief), and a ferret's wrapper. */
const FERRETRY_OPENINGS: readonly RegExp[] = [
  /^\[(?:ferretry|board|attention check|instructions updated)\]/u,
  /^&[A-Z]+\d+ (?:PR #\d+ CI is red|has had no activity|was reopened by|can go ahead)\b/u,
  /^&[A-Z]+\d+ → /u,
  /^Your card &[A-Z]+\d+\b/u,
  /^The owner marked &[A-Z]+\d+/u,
  /^The wait you declared\b/u,
  /^The Warden\b/u,
  /^Ferretry (?:restarted|could not|changed)\b/u,
  /^You changed code this turn without a card\b/u,
  /^You were (?:stopped|killed|migrated|revived)\b/u,
  /^Continue the assigned task\b/u,
  /^!?A\d+ (?:was answered|ended without a value)\b/u,
  /^The owner asked you to take over task &/u,
  /^The owner (?:answered|dismissed|removed|changed|wrote about) /u,
  /^\[answer to [\^!]/u,
  /^\[re [\^!]/u,
  // A ferret's message, as the mailbox wraps it, and a burst of them.
  /^\[(?:message|reply|question) from ferret\b/u,
  // A guest's, whose words Ferretry puts under a line of its own.
  /^\[message from a guest,/u,
  /^\[\d+ messages? from ferrets?\b/u,
];

/** The machine's note of where a reply was cut, with nothing else in the message. */
const CUT_NOTE_ALONE = /^\[cut after: (?:nothing|"[^\n]*")\]$/u;

/** Whether a user row's text is Ferretry's, another ferret's or a bare cut note: not the person's own words. */
export function notThePersonsWords(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed === '') return false;
  return (
    CUT_NOTE_ALONE.test(trimmed) ||
    parseFerretryNotice(trimmed) !== null ||
    parseHandoffPointer(trimmed) !== null ||
    parsePeerEnvelope(trimmed) !== null ||
    FERRETRY_OPENINGS.some(pattern => pattern.test(firstLine(trimmed)))
  );
}

/** A row of the conversation, as far as this needs it. */
interface UserRow {
  readonly kind: string;
  readonly text: string;
  readonly peer?: unknown;
}

/** The person's own row: a user row with no sending ferret whose words are not Ferretry's plumbing. */
export const isPersonsRow = (row: UserRow): boolean =>
  row.kind === 'user' && row.peer === undefined && !notThePersonsWords(typeof row.text === 'string' ? row.text : '');
