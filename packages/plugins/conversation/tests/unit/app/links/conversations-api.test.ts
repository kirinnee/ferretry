import { describe, expect, it } from 'bun:test';
import {
  readConversationPreview,
  readKeptConversations,
  readLinkableConversations,
} from '../../../../app/links/conversations-api.ts';
import { fakeClient } from '../../../support/app/fake-client.ts';
import { conversation, listing } from '../../../support/app/links.ts';

const LISTING = 'GET /v1/links/conversations';
const PREVIEW = 'GET /v1/links/conversations/:harness/:conversationId/preview';

describe('conversations api', () => {
  it('reads the listing with no query when nothing narrows it', async () => {
    const client = fakeClient({ [LISTING]: () => listing([conversation('a')]) });
    const read = await readLinkableConversations(client);
    expect(read.conversations.map(row => row.id)).toEqual(['a']);
    expect(client.calls[0]?.route).toBe(LISTING);
    expect(client.calls[0]?.query).toEqual({});
  });

  it('sends only the narrowing it has', async () => {
    const client = fakeClient({ [LISTING]: () => listing([]) });
    await readLinkableConversations(client, { harness: 'codex', q: 'shop page', limit: 20 });
    expect(client.calls[0]?.query).toEqual({ harness: 'codex', q: 'shop page', limit: '20' });
  });

  it('reads one conversation’s preview at its own address', async () => {
    const preview = { id: 'a-1', harness: 'codex', messages: [{ role: 'user' as const, text: 'Hi' }] };
    const client = fakeClient({ [PREVIEW]: () => preview });
    expect(await readConversationPreview(client, 'codex', 'a-1')).toEqual(preview);
    expect(client.calls[0]?.params).toEqual({ harness: 'codex', conversationId: 'a-1' });
  });
});

describe('kept conversations', () => {
  it('reads every page of the kept listing, 200 at a time, and one conversation seen on two pages once', async () => {
    const client = fakeClient({
      [LISTING]: call => {
        const cursor = (call as { query?: Record<string, string> }).query?.['cursor'];
        if (cursor === undefined) return listing([conversation('a'), conversation('b')], 3, undefined, 'two');
        return listing([conversation('b'), conversation('c')]);
      },
    });
    const read = await readKeptConversations(client);
    expect(read.conversations.map(row => row.id)).toEqual(['a', 'b', 'c']);
    expect(client.calls.map(call => call.query)).toEqual([
      { source: 'ferretry', limit: '200' },
      { source: 'ferretry', limit: '200', cursor: 'two' },
    ]);
  });
});
