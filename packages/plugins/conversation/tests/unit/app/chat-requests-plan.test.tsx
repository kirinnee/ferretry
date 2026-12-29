/** Which Requests a chat draws and after which row; the quiet line of one that is over. */
import { describe, expect, it } from 'bun:test';
import { isRequestOnScreen, publishRequestFeed, type RequestCard } from '@ferretry/app';
import { interact, mount } from '@ferretry/app/testing';
import type { FerretRequest } from '@ferretry/core-asks/contract/v2';
import { planChatRequests } from '../../../app/chat/chat-requests-plan.ts';
import {
  ChatRequestsAfter,
  ChatRequestsProvider,
  ChatRequestsTop,
  useChatRequests,
} from '../../../app/chat/chat-requests-view.tsx';
import type { TranscriptEntry } from '../../../app/chat/transcript-entries.ts';

const START = Date.parse('2026-12-28T10:00:00.000Z');
const minute = (n: number): number => START + n * 60_000;
const said = (id: string, at: number) => ({ id, at: minute(at) }) as unknown as TranscriptEntry;
const asked = (n: number, at: number, state: 'open' | 'ended' = 'ended'): FerretRequest => ({
  id: `A${String(n)}` as FerretRequest['id'],
  title: `Ask ${String(n)}`,
  at: new Date(minute(at)).toISOString() as FerretRequest['at'],
  state,
  ...(state === 'open'
    ? {}
    : { ended: { said: 'yes' as const, at: new Date(minute(at + 1)).toISOString() as FerretRequest['at'] } }),
});
const TALK = [said('a', 1), said('b', 5), said('c', 9)];
const ids = (rows: readonly FerretRequest[] | undefined): string[] => (rows ?? []).map(row => row.id);

describe('which Requests a chat draws', () => {
  it('draws nothing before the first read, or when the ferret has none', () => {
    expect(planChatRequests(TALK, undefined, undefined).after.size).toBe(0);
    expect(planChatRequests(TALK, { requests: [], more: false }, undefined).after.size).toBe(0);
  });

  it('lays each Request after the row that was last there when it was raised, and above the first when it is older than every row', () => {
    const plan = planChatRequests(TALK, { requests: [asked(3, 20), asked(2, 6), asked(1, 0)], more: false }, undefined);
    expect(ids(plan.top)).toEqual(['A1']);
    expect(ids(plan.after.get('b'))).toEqual(['A2']);
    expect(ids(plan.after.get('c'))).toEqual(['A3']);
    expect(plan.older).toBeUndefined();
  });

  it('while older messages are not loaded, lays only the Requests raised since the first loaded message', () => {
    const read = { requests: [asked(2, 6), asked(1, 0)], more: false };
    const partial = planChatRequests(TALK, read, 'more');
    expect(ids(partial.top)).toEqual([]);
    expect(ids(partial.after.get('b'))).toEqual(['A2']);
    // Once the start of the talk is there, the older one is laid above everything.
    expect(ids(planChatRequests(TALK, read, 'start').top)).toEqual(['A1']);
  });

  it('says in words, without a number, that older ones are not laid out when the daemon says there are more', () => {
    const plan = planChatRequests(TALK, { requests: [asked(1, 6)], more: true }, 'start');
    expect(plan.older).toBe('Older requests are not shown here.');
    expect(planChatRequests(TALK, { requests: [asked(1, 6)], more: true }, 'more').older).toBeUndefined();
  });
});

describe('a Request that is over, in a chat', () => {
  it('stands as one quiet line from the machine’s record, with its title and no button', async () => {
    const plan = planChatRequests(TALK, { requests: [asked(2, 6), asked(1, 0)], more: false }, 'start');
    const view = await mount(
      <ChatRequestsProvider daemon="m" plan={plan} refresh={() => undefined}>
        <ChatRequestsTop />
        <ChatRequestsAfter id="b" />
      </ChatRequestsProvider>,
    );
    try {
      const lines = [...view.container.querySelectorAll('[data-request-here="over"]')].map(line => line.textContent);
      expect(lines).toHaveLength(2);
      expect(lines[0]).toContain('Ask 1');
      expect(lines[0]).toContain('Allowed');
      expect(lines[1]).toContain('Ask 2');
      expect(view.container.querySelectorAll('button')).toHaveLength(0);
    } finally {
      await view.unmount();
    }
  });
});

describe('a Request that has just come to a chat', () => {
  it('is coming to the chat: the window waits for it, and the chat reads the ferret once when it opens', async () => {
    const reads: string[] = [];
    const client = {
      call: async (route: string) => {
        reads.push(route);
        return { requests: [] };
      },
    };
    const card = {
      key: 'k1',
      ask: 'A5',
      from: 'f1',
      pending: true,
      rank: 1,
      raisedAt: '2026-12-28T10:00:00.000Z',
      title: 'x',
      render: () => null,
    } as RequestCard;
    publishRequestFeed('m', { cards: [card], reading: 0, failed: 0, read: () => undefined });
    function Probe() {
      useChatRequests(client as never, 'm', 'f1');
      return null;
    }
    const view = await mount(<Probe />);
    try {
      await interact(async () => {
        for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      });
      expect(isRequestOnScreen('m', 'A5')).toBe(true);
      expect(isRequestOnScreen('m', 'A6')).toBe(false);
      expect(reads).toEqual(['GET /v1/ferrets/:ferretId/requests']);
    } finally {
      await view.unmount();
      publishRequestFeed('m', undefined);
    }
    expect(isRequestOnScreen('m', 'A5')).toBe(false);
  });
});
