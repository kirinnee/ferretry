/**
 * THE TOPIC CARDS, as the pages draw them: one small read (`GET /v1/topic-overview`) per page, and today's list when the daemon is older and
 * has no such address. Pure over a client; no React. The words a card says stand here so both pages (the Topics page, a ferret's side panel)
 * say them the same way.
 */
import type { TopicCards } from '@ferretry/core-asks/contract/v2';
import { readTopicCards } from '../../contract/index.ts';
import { readTopics, readTopicsOf, type TopicList } from './topic-list.ts';
import type { TopicCall } from '../../contract/index.ts';

/** What a page draws: cards, or (an older daemon) the list it drew before. */
export type Overview =
  | { readonly kind: 'cards'; readonly cards: TopicCards }
  | { readonly kind: 'rows'; readonly list: TopicList };

/**
 * The open topics of the machine (`ferret` empty) or of one ferret. A failed read is thrown, never an empty list; only an older daemon (404 or
 * 400 at THIS address) falls back to the list.
 */
export const readOverview = async (client: TopicCall, ferret: string): Promise<Overview> => {
  const cards = await readTopicCards(client, ferret === '' ? undefined : ferret);
  if (cards !== undefined) return { kind: 'cards', cards };
  return { kind: 'rows', list: ferret === '' ? await readTopics(client) : await readTopicsOf(client, ferret) };
};

/** "2 wait for you"; nothing at all for none (a card never says "0"). */
export const waitingWords = (count: number): string =>
  count <= 0 ? '' : count === 1 ? '1 waits for you' : `${count} wait for you`;

/** "4 decisions"; nothing for none. */
export const decisionWords = (count: number): string =>
  count <= 0 ? '' : count === 1 ? '1 decision' : `${count} decisions`;
