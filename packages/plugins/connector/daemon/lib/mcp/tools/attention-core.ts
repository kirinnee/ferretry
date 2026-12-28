/**
 * The agenda, as the connector reads it: who raised an item, whether it is open for the owner, which items a name means, and
 * how a spoken answer becomes the response an ask accepts — or why it cannot. Pure, over what `FleetGateway` reads.
 */
import { type AgendaItem, type AgendaKind, type AgendaResponse, agendaWakeAt } from '@ferretry/core-asks/contract';
import { ANSWER_IN_APP } from '@ferretry/core-asks/contract/v2';
import type { FerretSummary } from '@ferretry/core-ferrets/contract';
import { clip, oneLine } from '../format.ts';
import { type OpenAgendaItem, ToolFailure, type WholeRead, type WholeReply } from '../gateway.ts';
import { matchName } from '../names.ts';
import { type MaskedWhole, type WholeAgenda, maskWhole, wholeLine } from '../agenda-whole.ts';
import { callsignOf, resolveFerret } from './ferrets.ts';
import type { ToolEnvironment } from './spec.ts';

export function askerOf(item: AgendaItem, byId: ReadonlyMap<string, FerretSummary>): string {
  if (item.raisedBy === 'human') return 'you';
  if (item.raisedBy === 'daemon') return 'Ferretry';
  const session = byId.get(item.raisedBySession);
  return session === undefined ? (item.raisedByName ?? 'a ferret') : callsignOf(session);
}

/** True when the item sits on this ferret's board or the ferret raised it. */
export const belongsTo = (entry: OpenAgendaItem, wanted: FerretSummary): boolean =>
  entry.sessionId === wanted.id || (entry.item.raisedBy === 'agent' && entry.item.raisedBySession === wanted.id);

/**
 * True while an item is put away: snoozed, and not yet due. A snoozed item whose time has come is listed, even
 * before the daemon's minute timer has woken it.
 */
export const isAsleep = (item: AgendaItem, now: number): boolean => {
  const wake = agendaWakeAt(item);
  return item.parked?.reason === 'snoozed' && wake !== null && Date.parse(wake) > now;
};

/**
 * "Open for the owner now": not parked, or snoozed with its time come. The ONE predicate that decides what
 * list_attention shows, which items answer_attention may close, and which items count when two share an id.
 */
export const openForOwner = (item: AgendaItem, now: number): boolean =>
  item.parked === undefined || (item.parked.reason === 'snoozed' && !isAsleep(item, now));

/**
 * The items that carry `id`, narrowed to one ferret's when the caller names one. Shared by every tool that takes an
 * item id, so `get_attention` and `answer_attention` find the same item from the same words. A ferret the caller
 * NAMES is always honoured: when it has no such item the answer is a refusal, never another ferret's item that
 * happens to carry the same id. `counts` says which items are candidates at all: reading and snoozing see every
 * parked item, answering only the ones {@link openForOwner}.
 */
export async function itemsNamed(
  env: ToolEnvironment,
  items: readonly OpenAgendaItem[],
  id: string,
  ferret: string | undefined,
  counts: (item: AgendaItem) => boolean,
): Promise<OpenAgendaItem[]> {
  const found = items.filter(entry => entry.item.id === id && counts(entry.item));
  if (ferret === undefined) return found;
  const wanted = await resolveFerret(env.gateway, ferret, 'act');
  const mine = found.filter(entry => belongsTo(entry, wanted));
  if (mine.length === 0) throw new ToolFailure(`${callsignOf(wanted)} has no open item ${id}.`);
  return mine;
}

function optionsOf(item: AgendaItem): readonly string[] {
  return item.ask?.kind === 'multiple-choice' ? item.ask.options.map(option => option.label) : [];
}

/**
 * Text a ferret wrote, as one short line: the WHOLE raw text goes through the redaction door first and is cut
 * after, so a credential that spans the cutoff is never left as a fragment.
 */
const shortClean = async (env: ToolEnvironment, text: string, max: number): Promise<string> =>
  clip(oneLine(await env.clean(text)), max);

/** An item's name, cleaned then cut: its title, else its summary. */
export const itemName = async (env: ToolEnvironment, item: AgendaItem, max: number): Promise<string> =>
  await shortClean(env, item.title ?? item.subject, max);

const revisedWords = (version: number): string =>
  version > 1 ? ` (revised: say version ${String(version)} when you answer)` : '';

/** An item of the new form as such a line, read whole. One whose answer has a consequence names no version: it is answered by the mark of its whole read. */
export const wholeAttentionLine = (
  whole: MaskedWhole,
  item: AgendaItem,
  byId: ReadonlyMap<string, FerretSummary>,
): string =>
  `^${item.id}${revisedWords(whole.heavy ? 1 : whole.version)} — from ${askerOf(item, byId)} — ${wholeLine(whole)}`;

/** One open item as a line a voice reads: id, who asks, title, the question, its options, and when only the app can answer it. */
export async function attentionLine(
  env: ToolEnvironment,
  item: AgendaItem,
  byId: ReadonlyMap<string, FerretSummary>,
): Promise<string> {
  let whole: WholeRead;
  try {
    whole = await env.gateway.wholeAgenda(item.id);
  } catch (error) {
    if (!(error instanceof ToolFailure) || error.refused) throw error;
    // One item that cannot be read hides no other. What the list holds of it was cut before it came here, so only its title is said.
    return `^${item.id} — from ${askerOf(item, byId)} — ${await itemName(env, item, 80)} — I could not read this one just now.`;
  }
  if (whole === 'in-app')
    return `^${item.id} — from ${askerOf(item, byId)} — ${await itemName(env, item, 80)} — ${ANSWER_IN_APP}`;
  if (whole !== undefined) return wholeAttentionLine(await maskWhole(whole, env.clean), item, byId);
  const options = optionsOf(item);
  const choices = options.length === 0 ? '' : ` Options: ${options.join(', ')}.`;
  const appOnly = needsTheApp(item)
    ? ' Only the Ferretry app can answer this one.'
    : yesGivesRight(item)
      ? ' A yes to this one is taken only in the Ferretry app.'
      : '';
  return `^${item.id}${revisedWords(item.askVersion ?? 1)} — from ${askerOf(item, byId)} — ${await itemName(env, item, 80)} — ${await shortClean(env, item.why, 240)}${choices}${appOnly}`;
}

/** "A12", "^A12", "!A12", "a 12", "12" → "A12"; undefined when it is none of those. */
export function parseAttentionRef(raw: string): string | undefined {
  const match = /^\s*[!^]?\s*a?\s*0*([1-9][0-9]{0,8})\s*$/iu.exec(raw);
  return match === null ? undefined : `A${match[1]}`;
}

type AnswerShape =
  | { readonly kind: 'response'; readonly response: AgendaResponse }
  | { readonly kind: 'done' }
  | { readonly kind: 'refuse'; readonly sentence: string; readonly refused: boolean };

const YES = ['yes', 'yep', 'yeah', 'ok', 'okay', 'approve', 'approved', 'allow', 'allowed', 'good', 'sure'];
const NO = ['no', 'nope', 'reject', 'rejected', 'deny', 'denied', 'refuse'];
const bare = (text: string): string => text.toLowerCase().replace(/[^a-z]/gu, '');

/** The card kinds a spoken answer may close: a plain question, a choice, a yes/no, a review, a to-do, a note. */
const PLAIN_KINDS: readonly (AgendaKind | undefined)[] = [
  undefined,
  'task',
  'yesno',
  'permission',
  'choice',
  'review',
  'reply',
  'info',
];

/**
 * What makes an item an act only the OWNER does in the app, whatever its ask says: a held configuration change
 * (`confirms`), a card's task asks (`cardAsks`), a phone
 * approval, a 2FA seed, a sign-in rule, a form (`fields`), a typed value (`input`), a machine notice's cards.
 * Each of those is approved with a passkey or its own form, and a voice answer must never stand in for it.
 *
 * The primary defence is the daemon's boundary, which refuses these when the caller arrives governed; this is
 * the second, so the connector would not even TRY, and so it never reads like it could.
 */
const OWNER_ONLY_FIELDS = [
  'confirms',
  'cardAsks',
  'input',
  'phoneApproval',
  'twoFactorSeed',
  'signInRuleSuggestion',
  'signInRuleSuspended',
  'cards',
  'fields',
] as const satisfies readonly (keyof AgendaItem)[];

const OWNER_ONLY_SENTENCE = 'That one needs your passkey in the Ferretry app.';

/**
 * True for any item a spoken answer may not close. An ALLOW-list of plain asks, not a list of bad ones: an item
 * is answerable only when its kind is one of {@link PLAIN_KINDS} AND it carries none of the owner-only fields,
 * so a kind or field added later is refused until someone decides a voice may answer it.
 */
export function needsTheApp(item: AgendaItem): boolean {
  if (!PLAIN_KINDS.includes(item.kind)) return true;
  return OWNER_ONLY_FIELDS.some(field => item[field] !== undefined);
}

/**
 * A yes-or-no THE DAEMON asks (may this ferret merge, may it push to the default branch): its yes gives a right, so the daemon takes it from a paired
 * device alone and refuses the connector's (`right-questions.ts` in Asks, the first defence). Said here before, so nobody hears a promise.
 */
const yesGivesRight = (item: AgendaItem): boolean => item.kind === 'yesno' && item.raisedBy === 'daemon';

/**
 * The label a spoken answer means. An exact one (case and spacing folded only) always wins. A looser match never decides between labels that
 * carry a digit: the name folding collapses doubled characters, so "100" would otherwise pick "10".
 */
function pickLabel(labels: readonly string[], answer: string): string | undefined {
  const plain = (text: string): string => text.trim().replace(/\s+/gu, ' ').toLowerCase();
  const same = labels.filter(label => plain(label) === plain(answer));
  if (same.length === 1) return same[0];
  const result = matchName(answer, labels, label => ({ exact: [label], names: [] }));
  return result.kind === 'one' && !/\d/u.test(answer) && !/\d/u.test(result.item) ? result.item : undefined;
}

/** How a spoken answer becomes the response this item's ask accepts — or why it cannot. Pure. */
export function shapeAnswer(item: AgendaItem, answer: string): AnswerShape {
  if (item.kind === 'input')
    return {
      kind: 'refuse',
      sentence: 'That one asks for a value that can only be typed in the Ferretry app.',
      refused: true,
    };
  if (needsTheApp(item)) return { kind: 'refuse', sentence: OWNER_ONLY_SENTENCE, refused: true };
  if (yesGivesRight(item) && !NO.includes(bare(answer)))
    return { kind: 'refuse', sentence: ANSWER_IN_APP, refused: true };
  const ask = item.ask;
  if (ask === undefined || ask.kind === 'task') return { kind: 'done' };
  switch (ask.kind) {
    case 'open-question':
      return { kind: 'response', response: { kind: 'open-question', answer } };
    case 'permission': {
      const word = bare(answer);
      if (YES.includes(word)) return { kind: 'response', response: { kind: 'permission', decision: 'approve' } };
      if (NO.includes(word)) return { kind: 'response', response: { kind: 'permission', decision: 'reject' } };
      return { kind: 'refuse', sentence: 'That is a permission request. Say approve or reject.', refused: false };
    }
    case 'answer-review': {
      if (YES.includes(bare(answer))) return { kind: 'response', response: { kind: 'answer-review', verdict: 'good' } };
      return { kind: 'response', response: { kind: 'answer-review', verdict: 'clarify', clarification: answer } };
    }
    case 'multiple-choice': {
      const labels = ask.options.map(option => option.label);
      const choice = pickLabel(labels, answer);
      if (choice !== undefined) return { kind: 'response', response: { kind: 'multiple-choice', choice } };
      return { kind: 'refuse', sentence: `Pick one of these: ${labels.join(', ')}.`, refused: false };
    }
  }
}

/** What a person says when they have read a note; what they say when a thing they were asked to do is done. */
const SEEN = [...YES, 'gotit', 'read', 'readit', 'seen', 'seenit', 'noted', 'understood', 'thanks', 'thankyou', 'fine'];
const DONE = ['done', 'alldone', 'itsdone', 'didit', 'didthemall', 'finished', 'completed'];

type WholeShape =
  | {
      readonly kind: 'reply';
      readonly reply: WholeReply;
      /** Which of its options a choice picked: its place among them. */
      readonly picked?: number;
    }
  | { readonly kind: 'refuse'; readonly sentence: string; readonly refused: boolean };

/**
 * How a spoken answer becomes the reply an item of the new form takes, or why it cannot. A choice is answered BY ITS OPTION, never as a note.
 * Words that are no press are the owner's own words, and stay words. What only the app answers, and a form, are refused.
 */
export function shapeReply(whole: WholeAgenda, answer: string): WholeShape {
  if (!whole.answeredInChat) return { kind: 'refuse', sentence: ANSWER_IN_APP, refused: true };
  const { action, page } = whole;
  const word = bare(answer);
  const words = { kind: 'reply', reply: { type: 'words', text: answer } } as const;
  switch (action.type) {
    case 'choice': {
      const label = pickLabel(
        action.options.map(option => option.label),
        answer,
      );
      const option = action.options.find(each => each.label === label);
      return option === undefined
        ? {
            kind: 'refuse',
            sentence: `Pick one of these: ${action.options.map(each => each.label).join(', ')}.`,
            refused: false,
          }
        : { kind: 'reply', reply: { type: 'choice', choice: option.id }, picked: action.options.indexOf(option) };
    }
    case 'got-it':
      return (page?.type === 'todo' ? DONE : [...SEEN, ...DONE]).includes(word)
        ? { kind: 'reply', reply: { type: 'got-it' } }
        : words;
    case 'later':
      return words;
    case 'form': {
      const [steps] = action.fields;
      if (page?.type !== 'todo' || steps === undefined)
        return {
          kind: 'refuse',
          sentence: 'That one is a form. Fill it in in the Ferretry app.',
          refused: true,
        };
      return DONE.includes(word)
        ? {
            kind: 'reply',
            reply: { type: 'form', values: { [steps.id]: (steps.options ?? []).map(option => option.label) } },
          }
        : words;
    }
  }
}
