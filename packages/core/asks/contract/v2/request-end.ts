/**
 * HOW A REQUEST ENDED, said once for every place that shows it after the press (the chat's quiet line, the line on an item, the list that ticks itself):
 * from the machine's own record, never from words, and nothing of what was asked: a yes, a no, another answer, or that nobody answered in time.
 */
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { AskIdSchema } from './ids.ts';
import { isOwner } from './authority.ts';
import { rightNo } from './right-questions.ts';

export const REQUEST_SAID = ['yes', 'no', 'answered', 'late', 'other'] as const;
export type RequestSaid = (typeof REQUEST_SAID)[number];

/** What a quiet line says. `other`: it ended by itself (the ferret stopped, the cause went away). */
export const SAID_WORDS: Readonly<Record<RequestSaid, string>> = {
  yes: 'Allowed',
  no: 'Not allowed',
  answered: 'Answered',
  late: 'Nobody answered in time',
  other: 'It does not wait any more',
};

/**
 * A Request's stored title names no ferret ("A ferret needs a password"): the same words are read on a locked phone, where no name may stand.
 * Where the page knows whose it is, the card says the name ("Khyree needs a password"); the list and the chat's line say the same (an item's tab already calls a waiting Request by its card's own title).
 * Only a title that starts "A ferret" and a verb is changed; any other title, and a missing name, leave it as it is.
 */
export const nameTheFerret = (title: string, name: string | undefined): string => {
  const who = name?.trim() ?? '';
  return who === '' ? title : title.replace(/^A ferret (?=(?:needs|wants|signs|waits|asks)\b)/u, () => `${who} `);
};

/** A Request as an item shows it: its number and how it stands. Its words are read where the reader may read the Request itself. */
export const ShownRequestSchema = z.strictObject({
  id: AskIdSchema,
  state: z.enum(['open', 'ended']),
  ended: z.strictObject({ said: z.enum(REQUEST_SAID), at: InstantSchema, by: z.string().optional() }).optional(),
});
export type ShownRequest = z.infer<typeof ShownRequestSchema>;

/** The answer as it is stored; only what says yes or no is read. */
interface Given {
  readonly effect?: string | undefined;
  readonly choice?: string | undefined;
  readonly text?: string | undefined;
}

/** The Vault's ask for a value (its `inputRaiseKey`): it is closed with `approved` once the value was given, which allows nothing. */
const asksForValue = ({
  raiser,
  raiseKey,
}: {
  readonly raiser: string;
  readonly raiseKey: string | null | undefined;
}) => raiser === 'vault' && raiseKey?.startsWith('vault.input:') === true;

/** A choice that gives nothing, where the Request itself names neither its yes nor its no. */
const PLAIN_NO: ReadonlySet<string> = new Set(['no', 'deny', 'reject', 'not-now', 'keep']);

/** `yes` are the options the Request names as a yes, where it names any. "Allowed" is said only of a choice the Request itself calls a yes; one nobody named is "Answered". */
export function requestSaid(ended: {
  readonly raiser: string;
  readonly raiseKey: string | null | undefined;
  readonly closeReason?: string | null | undefined;
  readonly yes?: readonly string[] | undefined;
  readonly answer: Given | undefined;
}): RequestSaid {
  const { answer, yes = [] } = ended;
  if (ended.closeReason === 'approved') return asksForValue(ended) ? 'answered' : 'yes';
  if (ended.closeReason === 'refused') return 'no';
  if (ended.closeReason === 'expired') return 'late';
  if (answer === undefined || answer.effect === 'dismiss') return 'other';
  // What expiry answers for the person (`expiryAnswer`): never a yes, and nobody said it.
  if (answer.text?.startsWith('expired: ') === true) return 'late';
  if (answer.effect === 'approve') return 'yes';
  if (answer.effect === 'reject') return 'no';
  if (answer.effect !== 'choose' || answer.choice === undefined) return 'other';
  if (yes.includes(answer.choice)) return 'yes';
  const no = rightNo(ended);
  if (no !== undefined) return no.includes(answer.choice) ? 'no' : 'yes';
  return PLAIN_NO.has(answer.choice.toLowerCase()) ? 'no' : 'answered';
}

/** Whether the end of a Request was somebody's answer (a yes, a no, or another answer), and not something that ended by itself. */
export const requestEndedByPerson = ({ ended }: Pick<ShownRequest, 'ended'>): boolean =>
  ended?.said === 'yes' || ended?.said === 'no' || ended?.said === 'answered';

/**
 * How a Request ended, for the one quiet line every place draws (the chat, an item): what, who and when. `undefined` while it waits. Who is said only of an answer,
 * and only as "you" (the machine's own name, `host` or `device:…`, never leaves) or "another ferret".
 */
export const requestEnd = (
  request: Pick<ShownRequest, 'ended'>,
  clock: (at: string) => string,
): { readonly words: string; readonly who?: string; readonly when?: string } | undefined => {
  if (request.ended === undefined) return undefined;
  const { said, at, by } = request.ended;
  const pressed = requestEndedByPerson(request);
  return {
    words: SAID_WORDS[said],
    ...(pressed && by !== undefined ? { who: isOwner(by) ? 'you' : 'another ferret' } : {}),
    ...(at === '' ? {} : { when: clock(at) }),
  };
};

/** What a ferret is told that wrote `waiting` where not exactly one of its Requests waits. */
export const whichRequest = (waiting: readonly string[]): string =>
  waiting.length === 0
    ? 'no Request of yours waits now: `from-request: waiting` shows one that does'
    : `${waiting.length} Requests of yours wait: name one of them, ${waiting.map(ref => `\`from-request: ${ref}\``).join(' or ')}`;

/** Why an item may not show a number: one sentence, the same for one that does not exist, so it says nothing of another ferret's. */
export const notYourRequest = (ref: string): string =>
  `${ref} is no Request of yours or of a ferret you started: an item shows only those (\`fy agenda guide\`)`;

/** The most Requests one read of a ferret's own list gives (the newest). */
export const MOST_FERRET_REQUESTS = 100;

/** One Request of a ferret as its chat shows it: the number, its title, when it was raised and how it stands. Nothing of what was asked is here. */
export const FerretRequestSchema = z.strictObject({
  id: AskIdSchema,
  title: z.string().max(240),
  at: InstantSchema,
  state: z.enum(['open', 'ended']),
  ended: ShownRequestSchema.shape.ended,
});
export type FerretRequest = z.infer<typeof FerretRequestSchema>;

/** `more` is true when more Requests exist than were read. */
export const FerretRequestsSchema = z.strictObject({
  requests: z.array(FerretRequestSchema).max(MOST_FERRET_REQUESTS),
  more: z.literal(true).optional(),
});
export type FerretRequests = z.infer<typeof FerretRequestsSchema>;

/** Why a ferret reads no list of another ferret's Requests: one sentence, the same for a ferret that does not exist. */
export const notYourRequests = (ferret: string): string =>
  `${ferret} is not you or a ferret you started: you read only the Requests of yours and of those you started`;

/** The most Requests one read of their ends names. */
export const MOST_ENDS_ASKED = 20;

/** The ends of the Requests asked by number (the owner's list, a chat, an item say one word): each as an item shows it. A number that is no Request is left out. */
export const RequestEndsSchema = z.strictObject({ requests: z.array(ShownRequestSchema).max(MOST_ENDS_ASKED) });
export type RequestEnds = z.infer<typeof RequestEndsSchema>;
