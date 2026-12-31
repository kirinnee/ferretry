import { createHash } from 'node:crypto';
import {
  type AgendaAction,
  type AgendaRead,
  type AskId,
  type ItemDocument,
  type ItemFact,
  type ItemFactChange,
  type ItemPage,
  MAX_NOW,
  MAX_PART,
  NOT_NEEDED,
  itemOfRead,
  itemWords,
  needOf,
  paragraphs,
} from '../../../contract/v2/index.ts';
import type { AgendaRound } from '../../../contract/v2/index.ts';
import type { Compared } from '../unchanged.ts';
import { clipAtWord } from './clip-at-word.ts';

/** The request id the TOPIC of a `newTopic` item is made under: derived from the item's own, so one request makes both and a repeat finds the topic. */
export const itemTopicRequestId = (requestId: string): string =>
  `item-topic:${createHash('sha256').update(requestId).digest('hex').slice(0, 40)}`;

/** What a round asks, for the "asked again" rule: a choice's options or a form's fields. */
export const optionsOf = (action: AgendaAction): readonly unknown[] | undefined =>
  action.type === 'choice' ? action.options : action.type === 'form' ? action.fields : undefined;

const ownText = (item: Omit<ItemDocument, 'urgency' | 'newTopic'>) =>
  item.tabs === NOT_NEEDED ? [] : item.tabs.flatMap(tab => ('body' in tab ? [{ name: tab.id, body: tab.body }] : []));

/** A line that says whose wish it is or what the thing is stays true through every rewrite: only the others are asked about ("still true?"). */
const LASTING = /\b(?:wanted|asked|idea|about|context|premise|decided|what it is)\b/iu;
const overviewOfNow = (item: Pick<ItemDocument, 'overview'>): string | undefined =>
  (item.overview ?? []).flatMap(({ label, text }) => (LASTING.test(label) ? [] : [`${label}: ${text}`])).join('\n') ||
  undefined;

/** What is compared of an item written as a file: a part left out is never compared and never named. */
export const comparedOfItem = (item: Omit<ItemDocument, 'urgency' | 'newTopic'>): Compared => ({
  premise: overviewOfNow(item),
  whereWeAre: item.now,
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
  overview: 'premise',
  now: 'whereWeAre',
  steps: 'fields',
  sections: 'fields',
  recommended: 'recommendation',
};

/** An item's own name for a part, as the compare knows it (`overview` is the premise, `now` is whereWeAre). */
export const toCompared = (name: string): string => TO_COMPARED[name] ?? name;

/** The compare's sentence said back in the item's words. */
export const inItemWords = (sentence: string, fieldsName: 'fields' | 'steps' | 'sections' = 'fields'): string =>
  sentence
    .replace(/(?<!tab:)\bpremise\b/gu, 'overview')
    .replace(/(?<!tab:)\bwhereWeAre\b/gu, 'now')
    .replace(/(?<!tab:)\brecommendation\b/gu, 'recommended')
    .replace(/(?<!tab:)\bfields\b/gu, fieldsName);

type Written = Omit<ItemDocument, 'urgency' | 'newTopic'>;

/** An agenda written before items had a page, as one: what does not fit the first tab stands whole in a tab of its own. */
const asItem = (read: AgendaRead): Written => {
  const { title, premise, whereWeAre, context, links } = read.agenda;
  const { overview, now } = itemWords({ premise, whereWeAre, context });
  const fits = now.length <= MAX_NOW;
  return {
    ...{ topic: read.topic, title, type: 'got-it', after: 'Nothing more.', links },
    ...(overview.length === 0 ? {} : { overview: [...overview] }),
    now: fits ? now : clipAtWord(now, MAX_PART, '…'),
    tabs: fits ? NOT_NEEDED : [{ id: 'more', title: 'More', body: now }],
  };
};

/** The words without the sentence for the press that is gone now ("Look at the page. Press Got it."). */
const withoutGotIt = (now: string): string => {
  const parts = [...paragraphs(now)];
  const last = parts.pop();
  if (last === undefined || needOf(now) === undefined) return now;
  const kept = last
    .split(/(?<=[.!?])\s+/u)
    .filter(sentence => !/\bgot it\b/iu.test(sentence))
    .join(' ');
  return [...parts, ...(kept === '' ? [] : [kept])].join('\n\n');
};

/**
 * An item with a fact the program knows (`AsksApiV2.addFact`): the line first in "Now", and a Got it asks for the offer in its last paragraph. What the ferret
 * told is never cut; its Got it sentence and its `after` give way to the question. `undefined`: it is closed, being answered, a Request, answered with more than a Got it, or has no room for it.
 */
export function itemWithFact(read: AgendaRead, fact: ItemFact): Written | undefined {
  const { line } = fact;
  const plain = read.page === undefined ? read.action.type === 'got-it' : read.page.type === 'got-it';
  if ((read.state !== 'open' && read.state !== 'answered') || read.answering === true || read.request !== undefined)
    return undefined;
  if (read.page === undefined && !plain) return undefined;
  const offer = plain ? fact.offer : undefined;
  if (offer === undefined && (line === undefined || read.state === 'answered')) return undefined;
  const plainItem =
    read.page === undefined ? asItem(read) : itemOfRead({ topic: read.topic, agenda: read.agenda, page: read.page });
  const item =
    fact.task === undefined || plainItem.links.tasks.length > 0
      ? plainItem
      : { ...plainItem, links: { ...plainItem.links, tasks: [fact.task] } };
  const told = [line, offer === undefined ? item.now : withoutGotIt(item.now)].filter(
    part => part !== undefined && part !== '',
  );
  // An item that asks says something before its question: a Got it that said nothing but its press is named by its title.
  const now = [...(told.length === 0 ? [item.title] : told), ...(offer === undefined ? [] : [offer.need])].join('\n\n');
  if (now.length > MAX_NOW) return undefined;
  if (offer === undefined) return { ...item, now };
  return {
    ...{ ...item, now, type: 'choice', why: offer.why, after: offer.after },
    options: offer.options.map(option => ({ ...option })),
    recommended: offer.options[0]?.label,
  };
}

/**
 * An item with a fact of the program changed or taken off (`AsksApiV2.changeFact`). The line is its first paragraph and the question its last one: where either is not
 * there word for word, somebody wrote since, and nothing is changed.
 */
export function itemWithFactChanged(read: AgendaRead, { from, to }: ItemFactChange): Written | undefined {
  if (read.state !== 'open' || read.answering === true || read.request !== undefined || read.page === undefined)
    return undefined;
  const item = itemOfRead({ topic: read.topic, agenda: read.agenda, page: read.page });
  const parts = [...paragraphs(item.now)];
  if (from.line !== undefined && parts.shift() !== from.line) return undefined;
  if (from.need !== undefined && (item.type !== 'choice' || parts.pop() !== from.need)) return undefined;
  const { line, offer } = to;
  const kept = [...(line === undefined ? [] : [line]), ...parts];
  // What said nothing but its question is named by its title.
  const now = [...(kept.length === 0 ? [item.title] : kept), ...(offer === undefined ? [] : [offer.need])].join('\n\n');
  if (now.length > MAX_NOW) return undefined;
  if (from.need === undefined) return offer === undefined ? { ...item, now } : undefined;
  if (offer === undefined) {
    const { why: _why, options: _options, recommended: _recommended, ...told } = item;
    return { ...told, now, type: 'got-it', after: 'Nothing more.' };
  }
  return {
    ...{ ...item, now, why: offer.why, after: offer.after },
    options: offer.options.map(option => ({ ...option })),
    recommended: offer.options[0]?.label,
  };
}
