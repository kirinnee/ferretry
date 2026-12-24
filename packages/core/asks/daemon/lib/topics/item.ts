import { createHash } from 'node:crypto';
import {
  type AgendaAction,
  type AskId,
  type ItemDocument,
  type ItemPage,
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
  steps: 'fields',
  sections: 'fields',
};

/** An item's own name for a part, as the compare knows it (`about` is the premise, `where` is whereWeAre, `need` is the context). */
export const toCompared = (name: string): string => TO_COMPARED[name] ?? name;

/** The compare's sentence said back in the item's words. */
export const inItemWords = (sentence: string, fieldsName: 'fields' | 'steps' | 'sections' = 'fields'): string =>
  sentence
    .replace(/(?<!tab:)\bpremise\b/gu, 'about')
    .replace(/(?<!tab:)\bwhereWeAre\b/gu, 'where')
    .replace(/(?<!tab:)\bcontext\b/gu, 'need')
    .replace(/(?<!tab:)\bfields\b/gu, fieldsName);
