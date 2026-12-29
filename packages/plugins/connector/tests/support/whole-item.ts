import { ItemDocumentSchema, projectItem } from '@ferretry/core-asks/contract/v2';
import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import type { DelegateRequest, DelegateResponse } from '@ferretry/kernel/contract';
import { ok } from './mcp-fixtures.ts';

/** An item of the new form as the daemon answers it whole: made by Asks' own schema and projection, so it cannot drift from them. */
export function wholeItem(item: Readonly<Record<string, unknown>>, over: Readonly<Record<string, unknown>> = {}) {
  const document = ItemDocumentSchema.parse(
    itemFile({
      topic: 'A3',
      title: 'Region choice',
      type: 'got-it',
      about: 'The relay needs a home.',
      where: 'The relay is built.',
      need: 'Which region should the relay use?',
      tabs: 'not-needed',
      after: 'I set the relay up there.',
      ...item,
    }),
  );
  const { premise, whereWeAre, context, rounds, links, page } = projectItem(document, { topic: 'A3', tabTitles: {} });
  return {
    id: 'A12',
    etag: 'A12.v1',
    state: 'open',
    waiting: 'owner',
    lead: 'mwuanehg-4531fa9e',
    topic: 'A3',
    agenda: { title: document.title, topic: 'A3', premise, context, whereWeAre, rounds: [...rounds], links },
    action: rounds[0].action,
    page: { ...page, ticks: { round: 1, done: {} as Record<string, string> } },
    answeredInChat: true,
    ...over,
  };
}
export type WholeFixture = ReturnType<typeof wholeItem>;

export const REGION = {
  type: 'choice',
  options: [{ label: 'eu-west', detail: 'Near the owner.' }, { label: 'us-east' }],
  recommended: 'eu-west',
  why: 'It is the nearest one.',
} as const;

/** `GET /v1/agendas/:id` for these items; every other id is an item from before, which has no whole read (404). */
export const wholeRoute =
  (items: () => readonly WholeFixture[]) =>
  (call: DelegateRequest): DelegateResponse | undefined => {
    const id = call.method === 'GET' ? /^\/v1\/agendas\/(A\d+)$/u.exec(call.path)?.[1] : undefined;
    const found = items().find(each => each.id === id);
    return found === undefined ? undefined : ok(found);
  };
