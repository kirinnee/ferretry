/**
 * THE TAB OF A JOINED ITEM: what the other item gains when an agenda item is joined into it (`joining-items.ts`). Its words, the owner's replies in
 * the order of time and its links, copied by value and named with where they come from. A reply stands here as the reply to the OLD item: a yes is
 * history, never an answer to the item that holds this tab. A Request is never joined this way (it stays open), so
 * nothing that was typed into one can stand here.
 */
import {
  type AgendaAction,
  type AnswerInput,
  askReference,
  type ItemPage,
  isOwner,
  MAX_ITEM_TAB_BODY,
} from '../../../contract/v2/index.ts';
import { formWords } from '../../../contract/snapshot/agenda-form.ts';
import { NEW_ITEM_REASON } from '../near.ts';
import { type AskDb, idText } from '../store/rows.ts';
import { roundsWithReply } from './rounds-with-reply.ts';
import type { StoredAgenda } from './service-parts.ts';

/** One line written on an item outside its rounds (`ask_messages`). */
export interface MessageDb {
  readonly who: string;
  readonly text: string;
  readonly at: string;
}

/** Who writes a line of the program's own. */
const PROGRAM: ReadonlySet<string> = new Set(['daemon', 'asks']);

/** The longest title a tab may have. */
const MAX_TAB_TITLE = 80;

/** Whole characters only, until the text fits the limit counted as the schema counts it. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const chars = Array.from(text).slice(0, max - 1);
  while (chars.join('').length > max - 1) chars.pop();
  return `${chars.join('')}…`;
}

const refOf = (id: number): string => askReference(idText(id));

/** The owner's day is Pacific. */
const pacific = (at: string): string =>
  new Date(at).toLocaleString('en-US', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

export const tabTitleOf = (from: Pick<AskDb, 'id' | 'title'>): string =>
  clip(`${refOf(from.id)} · ${from.title}`, MAX_TAB_TITLE);

export const tabIdOf = (from: Pick<AskDb, 'id'>): string => `from-a${String(from.id)}`;
/** The id of a tab a join put there ({@link tabIdOf}, with a number where it was taken). */
export const JOINED_TAB = /^from-a\d+(?:-\d+)?$/u;

/** The same words in the plain text an older build reads (`plainContext`). */
export const sectionOf = (tab: { readonly title: string; readonly body: string }): string =>
  `## ${tab.title}\n\n${tab.body}`;

/** What the tab says when the words do not fit: where they are. No word is cut. */
export const pointerBody = (from: Pick<AskDb, 'id'>): string =>
  `This item was joined here. Its words, the replies to it, its links and its history stay whole under ${refOf(from.id)}: open ${refOf(from.id)} to read them.`;

/** A reply in words: the label of what was picked, the fields as they were filled in, and what was typed beside it. */
export function replyWords(answer: AnswerInput, action: AgendaAction | undefined): string {
  const picked =
    answer.choice === undefined
      ? undefined
      : ((action?.type === 'choice' ? action.options.find(option => option.id === answer.choice)?.label : undefined) ??
        answer.choice);
  const values = Object.entries(answer.values ?? {});
  const fields =
    values.length === 0
      ? undefined
      : action?.type === 'form'
        ? formWords(
            action.fields,
            values
              .filter(([, value]) => typeof value !== 'string' || value.trim() !== '')
              .map(([id, value]) => ({ id, picked: typeof value === 'string' ? value : [...value] })),
          )
        : values.map(([id, value]) => `${id}: ${typeof value === 'string' ? value : value.join(', ')}`).join('\n');
  const said = [picked, fields, answer.text].filter((part): part is string => part !== undefined && part !== '');
  if (said.length > 0) return said.join('\n');
  return answer.effect === 'dismiss' ? 'Put away without an answer' : 'Got it';
}

const indented = (text: string): string => text.replaceAll('\n', '\n  ');

const optionLine = (option: { readonly label: string; readonly detail?: string | undefined }): string =>
  `- ${option.label}${option.detail === undefined ? '' : `: ${option.detail}`}`;

/** What the last round asked: its options or its fields. A Got it asks for the press alone. */
function askedOf(action: AgendaAction): readonly string[] {
  if (action.type === 'choice') return action.options.map(optionLine);
  if (action.type === 'form')
    return action.fields.map(
      field =>
        `- ${field.label}${field.options === undefined ? '' : ` (${field.options.map(option => option.label).join(', ')})`}`,
    );
  return [];
}

const overviewOf = (row: Pick<AskDb, 'why'>, page: ItemPage | undefined): string =>
  page?.overview === undefined || page.overview.length === 0
    ? row.why
    : page.overview
        .map(box => `**${box.label}:** ${box.text}${box.more === undefined ? '' : `\n\n${box.more}`}`)
        .join('\n\n');

/** What its ferret said with `--new`, written with the item itself. The same words of anybody else, or later, are no such line. */
const whyNew = (row: Pick<AskDb, 'raised_at'>, line: MessageDb): boolean =>
  line.at === row.raised_at && line.text.startsWith(NEW_ITEM_REASON) && !isOwner(line.who) && !PROGRAM.has(line.who);

/** The whole tab, or `undefined`: it is longer than a tab may be. */
export function joinedBody(input: {
  readonly row: AskDb;
  readonly stored: StoredAgenda;
  readonly messages: readonly MessageDb[];
  /** Who joined it, when, and why. */
  readonly by: string;
  readonly at: string;
  readonly why?: string | undefined;
  /** Joined as the same question: why its ferret raised it as a new one is over, so that first line stays on the item alone. */
  readonly same?: boolean;
}): string | undefined {
  const { row, stored } = input;
  const messages =
    input.same === true ? input.messages.filter((line, at) => at > 0 || !whyNew(row, line)) : input.messages;
  const ref = refOf(row.id);
  const { page } = stored;
  const rounds = roundsWithReply(row, stored);
  const last = rounds.at(-1);
  const said = [
    ...rounds.flatMap(round =>
      round.reply === undefined
        ? []
        : [
            {
              at: round.reply.at as string,
              who: isOwner(round.reply.by) ? 'The owner' : 'A lead',
              text: replyWords(round.reply.answer as AnswerInput, round.action),
            },
          ],
    ),
    ...messages.map(message => ({
      at: message.at,
      who: isOwner(message.who) ? 'The owner' : PROGRAM.has(message.who) ? 'Ferretry' : 'Its ferret',
      text: message.text,
    })),
  ].sort((left, right) => (left.at < right.at ? -1 : left.at > right.at ? 1 : 0));
  const asked = last === undefined ? [] : askedOf(last.action);
  const done = Object.keys(page?.ticks.done ?? {});
  const ticked = (page?.steps ?? []).filter(step => done.includes(step.id));
  const links = [
    ...stored.links.tasks.map(task => `- &${task}`),
    ...stored.links.artifacts.map(artifact => `- ${artifact.title}: ${artifact.ref}`),
  ];
  const titled = tabTitleOf(row) === `${ref} · ${row.title}` ? ref : `${ref} «${row.title}»`;
  const parts = [
    `From ${titled}, joined here on ${pacific(input.at)} by ${input.by}${input.why === undefined ? '' : `: ${input.why}`}. It stays whole under ${ref}.`,
    overviewOf(row, page),
    stored.whereWeAre,
    ...(row.context === null || row.context === '' ? [] : [row.context]),
    ...(asked.length === 0
      ? []
      : [
          [
            `**What ${ref} asked${row.answer_json === null ? ', closed here without an answer' : ''}**`,
            asked.join('\n'),
          ].join('\n\n'),
        ]),
    ...(ticked.length === 0
      ? []
      : [[`**Steps the owner ticked on ${ref}**`, ticked.map(step => `- ${step.text}`).join('\n')].join('\n\n')]),
    ...(said.length === 0
      ? []
      : [
          [
            `**What was said to ${ref}** (these are replies to ${ref}, not to this item)`,
            said.map(line => `- ${pacific(line.at)}, ${line.who}: ${indented(line.text)}`).join('\n'),
          ].join('\n\n'),
        ]),
    ...(links.length === 0 ? [] : [[`**Links of ${ref}**`, links.join('\n')].join('\n\n')]),
  ];
  const body = parts.join('\n\n');
  return body.length > MAX_ITEM_TAB_BODY ? undefined : body;
}

/** The context with a section put at its end, and the context with exactly that section taken out (`undefined`: it is not there as it was written). */
export const withSection = (context: string, section: string): string =>
  context === '' ? section : `${context}\n\n${section}`;
export function withoutSection(context: string, section: string): string | undefined {
  const at = context.lastIndexOf(section);
  if (at < 0) return undefined;
  const before = context.slice(0, at);
  const after = context.slice(at + section.length);
  if (before.endsWith('\n\n')) return `${before.slice(0, -2)}${after}`;
  return after.startsWith('\n\n') ? `${before}${after.slice(2)}` : `${before}${after}`;
}
