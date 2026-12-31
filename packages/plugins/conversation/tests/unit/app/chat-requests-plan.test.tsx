/** Which Requests a chat draws and after which row; the quiet line of one that is over. */
import { describe, expect, it } from 'bun:test';
import { isRequestOnScreen, publishRequestFeed, type RequestCard } from '@ferretry/app';
import { interact, mount } from '@ferretry/app/testing';
import { type FerretRequest, requestEnd } from '@ferretry/core-asks/contract/v2';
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
      <ChatRequestsProvider along={() => undefined} daemon="m" plan={plan} refresh={() => undefined}>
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
      anywhere: true,
      pending: true,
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

  it('is announced once for each Request that is new to the chat, only for a card that may be drawn whole there, and never under an item', async () => {
    const reads: string[] = [];
    const client = {
      call: async (route: string) => {
        reads.push(route);
        return { requests: [] };
      },
    };
    const make = (key: string, ask: string, anywhere: boolean): RequestCard =>
      ({
        key,
        ask,
        from: 'f1',
        pending: true,
        raisedAt: '2026-12-28T10:00:00.000Z',
        title: 'x',
        render: () => null,
        ...(anywhere ? { anywhere: true as const } : {}),
      }) as RequestCard;
    const feed = (cards: RequestCard[]) => ({ cards, reading: 0, failed: 0, read: () => undefined });
    function Probe({ draws }: { readonly draws: boolean }) {
      useChatRequests(client as never, 'm', 'f1', draws);
      return null;
    }
    // A password (no anywhere) never waits; under an item (draws false) nothing waits.
    publishRequestFeed('m', feed([make('k1', 'A5', true), make('k2', 'A6', false)]));
    const view = await mount(<Probe draws />);
    const under = await mount(<Probe draws={false} />);
    try {
      await interact(async () => {
        for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      });
      expect(isRequestOnScreen('m', 'A5')).toBe(true);
      expect(isRequestOnScreen('m', 'A6')).toBe(false);
      // The first one is held by its card, then a second Request comes: the first is not announced again.
      publishRequestFeed('m', feed([make('k1', 'A5', true), make('k3', 'A7', true)]));
      await interact(async () => {
        for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      });
      expect(isRequestOnScreen('m', 'A7')).toBe(true);
    } finally {
      await under.unmount();
      await view.unmount();
      publishRequestFeed('m', undefined);
    }
  });
});

describe('a chat that lies under an open item', () => {
  it('announces nothing while the item is in front, and the request once when the item goes', async () => {
    const client = { call: async () => ({ requests: [] }) };
    const card = {
      key: 'k1',
      ask: 'A9',
      from: 'f1',
      anywhere: true,
      pending: true,
      raisedAt: '2026-12-28T10:00:00.000Z',
      title: 'x',
      render: () => null,
    } as RequestCard;
    publishRequestFeed('m', { cards: [card], reading: 0, failed: 0, read: () => undefined });
    function Probe({ draws }: { readonly draws: boolean }) {
      useChatRequests(client as never, 'm', 'f1', draws);
      return null;
    }
    const view = await mount(<Probe draws={false} />);
    try {
      await interact(async () => {
        for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      });
      expect(isRequestOnScreen('m', 'A9')).toBe(false);
      await view.render(<Probe draws />);
      await interact(async () => {
        for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      });
      expect(isRequestOnScreen('m', 'A9')).toBe(true);
    } finally {
      await view.unmount();
      publishRequestFeed('m', undefined);
    }
  });
});

describe('how a Request that is over is told in a chat', () => {
  const clock = (at: string): string => `at ${at}`;
  it('names who only for an answer, as you or another ferret, never the machine’s own name; nobody for one that ended by itself', () => {
    const ended = (said: 'yes' | 'no' | 'answered' | 'late' | 'other', by?: string) => ({
      ended: { said, at: '2026-12-28T10:00:00.000Z' as FerretRequest['at'], ...(by === undefined ? {} : { by }) },
    });
    expect(requestEnd(ended('yes', 'device:8f2c'), clock)).toEqual({
      words: 'Allowed',
      who: 'you',
      when: 'at 2026-12-28T10:00:00.000Z',
    });
    expect(requestEnd(ended('no', 'host'), clock)?.who).toBe('you');
    expect(requestEnd(ended('answered', 'f-wren'), clock)?.who).toBe('another ferret');
    expect(requestEnd(ended('late', 'host'), clock)?.who).toBeUndefined();
    expect(requestEnd(ended('other'), clock)?.words).toBe('It does not wait any more');
    expect(requestEnd({}, clock)).toBeUndefined();
  });
});

describe('a card with the Undo of a change, in a chat', () => {
  const undoCard = (): RequestCard =>
    ({
      key: 'k-undo',
      anywhere: true,
      version: '1',
      ask: 'A2',
      from: 'f1',
      pending: false,
      afterwards: true,
      raisedAt: '2026-12-28T10:00:00.000Z',
      title: 'Changed Limits',
      render: () => (
        <button data-undo-keep="" type="button">
          Keep
        </button>
      ),
    }) as unknown as RequestCard;
  const draw = async (lift: HTMLElement | null) => {
    publishRequestFeed('m', { cards: [undoCard()], reading: 0, failed: 0, read: () => undefined });
    const plan = planChatRequests(TALK, { requests: [asked(2, 6)], more: false }, 'start');
    return await mount(
      <ChatRequestsProvider along={() => undefined} daemon="m" lift={lift} plan={plan} refresh={() => undefined}>
        <ChatRequestsAfter id="b" />
      </ChatRequestsProvider>,
    );
  };

  it('stands in the strip at the foot of the chat, not between the rows, where the follow-up message cannot push it out of sight', async () => {
    const lift = document.createElement('div');
    document.body.append(lift);
    const view = await draw(lift);
    try {
      expect(lift.querySelector('[data-undo-keep]')).not.toBeNull();
      expect(view.container.querySelector('[data-undo-keep]')).toBeNull();
      expect(view.container.querySelector('[data-chat-request-lifted]')).not.toBeNull();
    } finally {
      await view.unmount();
      lift.remove();
      publishRequestFeed('m', undefined);
    }
  });

  it('stands between the rows where the chat has no such strip', async () => {
    const view = await draw(null);
    try {
      expect(view.container.querySelector('[data-undo-keep]')).not.toBeNull();
      expect(view.container.querySelector('[data-chat-request-lifted]')).toBeNull();
    } finally {
      await view.unmount();
      publishRequestFeed('m', undefined);
    }
  });

  it('is the only kind of card that goes there: a card that waits for its yes stays between the rows', async () => {
    const lift = document.createElement('div');
    document.body.append(lift);
    const waiting = {
      ...undoCard(),
      pending: true,
      afterwards: undefined,
      render: () => (
        <button data-yes="" type="button">
          Yes
        </button>
      ),
    };
    publishRequestFeed('m', {
      cards: [waiting as unknown as RequestCard],
      reading: 0,
      failed: 0,
      read: () => undefined,
    });
    const plan = planChatRequests(TALK, { requests: [asked(2, 6, 'open')], more: false }, 'start');
    const view = await mount(
      <ChatRequestsProvider along={() => undefined} daemon="m" lift={lift} plan={plan} refresh={() => undefined}>
        <ChatRequestsAfter id="b" />
      </ChatRequestsProvider>,
    );
    try {
      expect(view.container.querySelector('[data-yes]')).not.toBeNull();
      expect(lift.querySelector('[data-yes]')).toBeNull();
    } finally {
      await view.unmount();
      lift.remove();
      publishRequestFeed('m', undefined);
    }
  });
});
