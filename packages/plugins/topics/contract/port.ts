import { definePort } from '@ferretry/kernel/contract';

/**
 * The word that a topic's page is drawn on this machine. It carries nothing: Agenda fills two tabs of that page and shows a topic's pages
 * inside its items, so its app half reads this contract, and a client half may read only a contract its manifest consumes
 * (`contract-consumes`). Agenda `uses` the port: optional, no start order, so the Agenda is whole with Topics off.
 */
export const TopicPagesPort = definePort<{ readonly drawn: true }>('topics.pages');
