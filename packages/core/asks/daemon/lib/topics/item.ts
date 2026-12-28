import { createHash } from 'node:crypto';
import {
  type AgendaAction,
  type AgendaRead,
  type AskId,
  type ItemDocument,
  type ItemFact,
  type ItemPage,
  MAX_PART,
  NOT_NEEDED,
  itemOfRead,
} from '../../../contract/v2/index.ts';
import type { AgendaRound } from '../../../contract/v2/index.ts';
import type { Compared } from '../unchanged.ts';

/** The request id the TOPIC of a `newTopic` item is made under: derived from the item's own, so one request makes both and a repeat finds the topic. */
export const itemTopicRequestId = (requestId: string): string =>
  `item-topic:${createHash('sha256').update(requestId).digest('hex').slice(0, 40)}`;

/** What a round asks, for the "asked again" rule: a choice's options or a form's fields. */
export const optionsOf = (action: AgendaAction): readonly unknown[] | undefined =>
  action.type === 'choice' ? action.options : action.type === 'form' ? action.fields : undefined;

const ownText = (item: Omit<ItemDocument, 'urgency' | 'newTopic'>) =>
  item.tabs === NOT_NEEDED ? [] : item.tabs.flatMap(tab => ('body' in tab ? [{ name: tab.id, body: tab.body }] : []));

/** What is compared of an item written as a file: a part left out is never compared and never named. */
export const comparedOfItem = (item: Omit<ItemDocument, 'urgency' | 'newTopic'>): Compared => ({
  premise: item.about === NOT_NEEDED ? undefined : item.about,
  whereWeAre: item.where === NOT_NEEDED ? undefined : item.where,
  context: item.need === NOT_NEEDED ? undefined : item.need,
  basis: item.basis === NOT_NEEDED ? undefined : item.basis,
  around: item.context === NOT_NEEDED ? undefined : item.context,
  recommendation: item.why,
  options: item.options?.map(option => ({ label: option.label, detail: option.detail })),
  fields: item.steps ?? item.fields ?? item.sections?.filter(section => section.field !== undefined),
  tabs: ownText(item),
});

/** What the stored item says, in the same shape: from its page when it has one, else only its plain premise and where. */
export function comparedOfStored(
  topic: AskId,
  row: { readonly title: string; readonly why: string },
  stored: {
    readonly whereWeAre: string;
    readonly rounds: readonly AgendaRound[];
    readonly links: ItemDocument['links'];
    readonly page?: ItemPage | undefined;
  },
): Compared {
  if (stored.page === undefined) return { premise: row.why, whereWeAre: stored.whereWeAre };
  return comparedOfItem(
    itemOfRead({
      topic,
      agenda: {
        title: row.title,
        premise: row.why,
        whereWeAre: stored.whereWeAre,
        rounds: stored.rounds,
        links: stored.links,
      },
      page: stored.page,
    }),
  );
}

const TO_COMPARED: Readonly<Record<string, string>> = {
  about: 'premise',
  where: 'whereWeAre',
  need: 'context',
  context: 'around',
  steps: 'fields',
  sections: 'fields',
  recommended: 'recommendation',
};

/** An item's own name for a part, as the compare knows it (`about` is the premise, `where` is whereWeAre, `need` is the context, `context` is around). */
export const toCompared = (name: string): string => TO_COMPARED[name] ?? name;

/** The compare's sentence said back in the item's words. */
export const inItemWords = (sentence: string, fieldsName: 'fields' | 'steps' | 'sections' = 'fields'): string =>
  sentence
    .replace(/(?<!tab:)\bpremise\b/gu, 'about')
    .replace(/(?<!tab:)\bwhereWeAre\b/gu, 'where')
    .replace(/(?<!tab:)\bcontext\b/gu, 'need')
    .replace(/(?<!tab:)\baround\b/gu, 'context')
    .replace(/(?<!tab:)\brecommendation\b/gu, 'recommended')
    .replace(/(?<!tab:)\bfields\b/gu, fieldsName);

type Written = Omit<ItemDocument, 'urgency' | 'newTopic'>;

/** An agenda written before items had a page, as one: what does not fit a part stands whole in a tab. */
const asItem = (read: AgendaRead): Written => {
  const { title, premise, whereWeAre, context, links } = read.agenda;
  const long = [premise, whereWeAre].filter(words => words.length > MAX_PART);
  const body = [...long, ...(context === '' ? [] : [context])].join('\n\n');
  return {
    ...{ topic: read.topic, title, type: 'got-it', need: NOT_NEEDED, after: 'Nothing more.', links },
    about: premise.length > MAX_PART ? NOT_NEEDED : premise,
    where: whereWeAre.length > MAX_PART ? NOT_NEEDED : whereWeAre,
    tabs: body === '' ? NOT_NEEDED : [{ id: 'more', title: 'More', body }],
  };
};

/** `words` with `line` before them; `undefined` when a part cannot hold both. */
const before = (line: string, words: string): string | undefined => {
  const both = words === NOT_NEEDED ? line : `${line} ${words}`;
  return both.length > MAX_PART ? undefined : both;
};

/** What a Got it still asked for besides the press that is gone now ("Look at the page. Press Got it."). */
const withoutGotIt = (need: string): string =>
  need === NOT_NEEDED
    ? ''
    : need
        .split(/(?<=[.!?])\s+/u)
        .filter(sentence => !/\bgot it\b/iu.test(sentence))
        .join(' ');

/**
 * An item with a fact the program knows (`AsksApiV2.addFact`): the line first, in "where" or, when that is full, in "need"; and a Got it asks for the offer.
 * What the ferret told is never cut; its Got it sentence and its `after` give way to the question. `undefined`: it is closed, being answered, a Request, answered with more than a Got it, or has no room.
 */
export function itemWithFact(read: AgendaRead, fact: ItemFact): Written | undefined {
  const { line } = fact;
  const plain = read.page === undefined ? read.action.type === 'got-it' : read.page.type === 'got-it';
  if ((read.state !== 'open' && read.state !== 'answered') || read.answering === true || read.request !== undefined)
    return undefined;
  if (read.page === undefined && !plain) return undefined;
  const offer = plain ? fact.offer : undefined;
  if (offer === undefined && (line === undefined || read.state === 'answered')) return undefined;
  const item =
    read.page === undefined ? asItem(read) : itemOfRead({ topic: read.topic, agenda: read.agenda, page: read.page });
  let { where, need } = item;
  if (offer !== undefined) {
    const kept = `${offer.need} ${withoutGotIt(need)}`.trim();
    if (kept.length > MAX_PART) return undefined;
    need = kept;
  }
  if (line !== undefined) {
    const first = before(line, where);
    const second = first === undefined ? before(line, need) : undefined;
    if (first === undefined && second === undefined) return undefined;
    where = first ?? where;
    need = second ?? need;
  }
  if (offer === undefined) return { ...item, where, need };
  return {
    ...{ ...item, where, need, type: 'choice', why: offer.why, after: offer.after },
    options: offer.options.map(option => ({ ...option })),
    recommended: offer.options[0]?.label,
  };
}
