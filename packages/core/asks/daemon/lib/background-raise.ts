/**
 * A BACKGROUND FERRET OPENS NOTHING FOR THE OWNER (owner, 2026-12-26: "background ferrets should NOT even be allowed to open agendas").
 *
 * Two kinds of ferret are refused an item and a notice, before anything is stored:
 * - one that another ferret started (it has a lead), whatever its mode;
 * - one that works on its own (`auto`), has no lead, and was started by an agent or the daemon, never by a person.
 * A ferret a PERSON started is never refused, also in `auto` (the New ferret page starts there by default): nobody else could hear its question.
 *
 * NO QUESTION FALLS SILENT: the daemon itself hands the refused words on to the lead, once, as that ferret's own message. With no lead, or
 * one that has ended, the refusal tells the ferret to say it in its own result. What blocks a ferret (a Request, a value to type, an
 * approval) and what a program raises never comes through here.
 */
import { NoEffectError } from '@ferretry/kernel/contract';
import { type ItemDocument, plainContext } from '../../contract/v2/item-page.ts';
import type { AgendaCreate } from '../../contract/v2/topics.ts';
import { digestOf } from '../../contract/v2/receipts.ts';
import { SUB_FERRET_MAY_ON_AGENDA, type SubFerretDirectory, subFerretRefusal } from './sub-ferret/index.ts';

/** What a ferret tried to put before the owner, in words its lead can read. */
export interface RaisedWords {
  readonly what: 'item' | 'notice';
  readonly text: string;
}

/** What is read of a ferret here: whether it works in the background with nobody who started it by hand, and whether it still runs. */
export interface RaiserLook {
  readonly background: boolean;
  readonly live: boolean;
}

export interface RaiseRefusalDeps {
  readonly subFerrets: SubFerretDirectory;
  /** `undefined`: no such ferret. */
  readonly look?: (ferret: string) => Promise<RaiserLook | undefined>;
  /** Hands words to a ferret as another's message, once per `sendId`; it never starts a stopped one. */
  readonly tell?: (to: string, text: string, sendId: string, from: string) => Promise<unknown>;
  /** The time now (an ISO instant). */
  readonly now?: () => string;
}

/** Throws when this ferret may put nothing before the owner. `blocks`: the raise is a value to type or an approval it cannot go on without. */
export type RefuseRaise = (
  ferret: string,
  words: () => RaisedWords,
  options?: { readonly blocks?: boolean },
) => Promise<void>;

const OWN_RESULT =
  'Say all of it at the end of your turn, in your own chat and result: what is needed, what you would pick, and what waits for it.';

export const handedOnRefusal = (what: string, lead: string): string =>
  `You are a sub-ferret, so no ${what} was made for the owner. The daemon hands your words on to your lead ${lead} now, whole: do not send them again. Go on with what does not wait for the answer; it comes to you as a message.`;

export const leadEndedRefusal = (what: string, lead: string): string =>
  `You are a sub-ferret, so no ${what} was made for the owner, and your lead ${lead} has ended. ${OWN_RESULT}`;

export const aloneRefusal = (what: string): string =>
  `You work in the background and no person started you, so no ${what} was made for the owner, and you have no lead who could ask. ${OWN_RESULT}`;

/** The message the lead reads. It speaks as the ferret whose message it is. */
const handedOnText = ({ what, text }: RaisedWords): string =>
  [
    `I tried to put this ${what} before the owner. I work for you, so it comes to you instead.`,
    'Decide it if you can, and tell me. What you cannot decide you ask in your own name, with your pick; several such questions go together.',
    '',
    text,
  ].join('\n');

export function raiseRefusal({ subFerrets, look, tell, now }: RaiseRefusalDeps): RefuseRaise {
  return async (ferret, words, options) => {
    const refused = await subFerretRefusal(subFerrets, ferret, 'raise an agenda item', SUB_FERRET_MAY_ON_AGENDA);
    if (refused === null) {
      if (options?.blocks === true) return;
      // A record that cannot be read refuses nothing: an item too many is better than a question of the owner's own ferret lost.
      if ((await look?.(ferret).catch((): undefined => undefined))?.background !== true) return;
      throw new NoEffectError(409, aloneRefusal(words().what), 'background');
    }
    const lead = await subFerrets.leadOf(ferret).catch((): undefined => undefined);
    // Who started it cannot be read, or nothing can carry a message: the plain refusal, which names what to do by hand.
    if (lead === undefined || tell === undefined) throw new NoEffectError(403, refused, 'forbidden');
    const said = words();
    const address = await subFerrets.addressOf(lead).catch(() => lead);
    // A lead that cannot be looked up counts as running: the message waits for it either way.
    const found = await (look?.(lead) ?? Promise.resolve(undefined)).then(
      seen => seen?.live === true,
      () => true,
    );
    if (!found) throw new NoEffectError(403, leadEndedRefusal(said.what, address), 'forbidden');
    const text = handedOnText(said);
    // One message a day for the same words, however often they are tried and under whatever request id: said again tomorrow, they are news.
    const day = now?.().slice(0, 10) ?? '';
    const sendId = `handed-on:${digestOf('handed-on', [lead, ferret, day, text])}`;
    const handed = await tell(lead, text, sendId, ferret).then(
      () => true,
      () => false,
    );
    throw new NoEffectError(403, handed ? handedOnRefusal(said.what, address) : refused, 'forbidden');
  };
}

interface Labelled {
  readonly label: string;
  readonly detail?: string | undefined;
  readonly description?: string | undefined;
}

/** The answers offered, one line each. */
export const optionLines = (options: readonly Labelled[] | undefined): string | undefined =>
  options === undefined || options.length === 0
    ? undefined
    : options
        .map(({ label, detail, description }) => {
          const more = detail ?? description;
          return more === undefined ? `- ${label}` : `- ${label}: ${more}`;
        })
        .join('\n');

/** The fields of a form: each question, and its answers under it. */
export const fieldLines = (
  fields: readonly { readonly label: string; readonly options?: readonly Labelled[] | undefined }[] | undefined,
): string | undefined =>
  fields === undefined || fields.length === 0
    ? undefined
    : fields
        .map(({ label, options }) => [`- ${label}`, optionLines(options)?.replace(/^/gmu, '  ')])
        .map(lines => lines.filter(line => line !== undefined).join('\n'))
        .join('\n');

/** The parts that say something, under the title. */
export const wordsOfParts = (
  what: RaisedWords['what'],
  title: string,
  parts: readonly (string | null | undefined)[],
): RaisedWords => ({
  what,
  text: [`**${title}**`, ...parts.filter(part => part !== undefined && part !== null && part.trim() !== '')].join(
    '\n\n',
  ),
});

const picked = (label: string | undefined, why: string | undefined): string | undefined =>
  label === undefined ? undefined : `My pick: ${[label, why].filter(part => part !== undefined).join(', because ')}`;

/** An item file, whole: every part its writer filled in. */
export function wordsOfItem(item: ItemDocument): RaisedWords {
  const { title, overview, now } = item;
  return wordsOfParts('item', title, [
    overview?.map(({ label, text, more }) => [`${label}: ${text}`, more].filter(Boolean).join('\n')).join('\n'),
    now,
    plainContext(item, { topic: item.topic ?? 'A1', tabTitles: {} }),
    optionLines(item.options),
    picked(item.recommended, item.why),
    fieldLines(item.fields),
  ]);
}

/** An agenda written by the older door, whole. */
export function wordsOfAgenda({ agenda }: AgendaCreate): RaisedWords {
  const action = agenda.rounds[0]?.action;
  const choice = action?.type === 'choice' ? action : undefined;
  return wordsOfParts('item', agenda.title, [
    agenda.premise,
    agenda.whereWeAre,
    agenda.context,
    optionLines(choice?.options),
    picked(choice?.options.find(({ id }) => id === choice.recommended)?.label, choice?.why),
    action?.type === 'form' ? fieldLines(action.fields) : undefined,
  ]);
}
