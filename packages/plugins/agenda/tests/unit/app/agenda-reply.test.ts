/** AN AGENDA ANSWERED ON ITS ROW: the round a button is drawn for, which agendas offer one, and the one reply it sends. */

import { describe, expect, it } from 'bun:test';
import {
  agendaInPlace,
  opensFirst,
  readShown,
  ROUND_CHANGED,
  replyToAgenda,
  type ShownRound,
} from '../../../app/lib/agenda-reply.ts';
import type { AgendaCall } from '../../../app/lib/agenda-call.ts';
import { row } from '../../support/app/ask-world.ts';

const GOT_IT: ShownRound = { type: 'got-it', etag: 'A1.v3' };
const CHOICE: ShownRound = { type: 'choice', etag: 'A1.v3', recommended: 'approve' };

describe('the button an agenda row offers', () => {
  it('is Got it for a got-it round and Use default for a choice round, and nothing without a round', () => {
    const agenda = row(1, { type: 'agenda' });
    expect(agendaInPlace(agenda, GOT_IT)).toEqual({ label: 'Got it' });
    expect(agendaInPlace(agenda, CHOICE)).toEqual({ label: 'Use default' });
    expect(agendaInPlace(agenda, undefined)).toBeUndefined();
  });

  it('is nothing for a row that is not an open agenda on the owner’s turn', () => {
    expect(agendaInPlace(row(1, { type: 'task' }), GOT_IT)).toBeUndefined();
    expect(agendaInPlace(row(2, { type: 'agenda', state: 'answered' }), GOT_IT)).toBeUndefined();
    expect(agendaInPlace(row(3, { type: 'agenda', waiting: 'ferret' }), GOT_IT)).toBeUndefined();
  });
});

/** An agenda whose round is `now()` each time it is read, and every reply that reaches it. */
const clientOf = (now: () => { etag?: string; action: unknown } | unknown, sent: unknown[] = []): AgendaCall =>
  ({
    call: async (
      route: string,
      init?: { params?: { id?: string }; body?: unknown; headers?: Record<string, string> },
    ) => {
      if (route === 'GET /v1/agendas/:id') return now();
      expect(route).toBe('POST /v1/agendas/:id/answer');
      sent.push({ id: init?.params?.id, body: init?.body, once: init?.headers?.['x-fy-request-id'] !== undefined });
      return { answered: true };
    },
  }) as unknown as AgendaCall;

describe('reading the round a button stands for', () => {
  it('reads a got-it, a choice with a default, and nothing for a form, a choice with no default or a failed read', async () => {
    expect(
      await readShown(
        clientOf(() => ({ etag: 'A1.v3', action: { type: 'got-it' } })),
        'A1',
      ),
    ).toEqual(GOT_IT);
    expect(
      await readShown(
        clientOf(() => ({ etag: 'A1.v3', action: { type: 'choice', recommended: 'approve' } })),
        'A1',
      ),
    ).toEqual(CHOICE);
    expect(
      await readShown(
        clientOf(() => ({ etag: 'A1.v3', action: { type: 'form' } })),
        'A1',
      ),
    ).toBeUndefined();
    expect(
      await readShown(
        clientOf(() => ({ etag: 'A1.v3', action: { type: 'choice' } })),
        'A1',
      ),
    ).toBeUndefined();
    expect(
      await readShown(
        clientOf(() => ({ nonsense: true })),
        'A1',
      ),
    ).toBeUndefined();
  });
});

describe('an item that is answered on its own page only', () => {
  const PAGE: ShownRound = { type: 'page', etag: 'A1.v3' };
  const item = (type: string, action: unknown = { type: 'got-it' }, sent: unknown[] = []) =>
    clientOf(() => ({ etag: 'A1.v3', action, page: { type } }), sent);

  it('is a to-do, a form, a long form and any kind this app does not know, whatever its action is', async () => {
    for (const type of ['todo', 'form', 'long-form', 'a-newer-kind']) {
      expect(await readShown(item(type), 'A1')).toEqual(PAGE);
      expect(await readShown(item(type, { type: 'choice', recommended: 'approve' }), 'A1')).toEqual(PAGE);
    }
  });

  it('leaves an item that is a Got it or a choice its one tap', async () => {
    expect(await readShown(item('got-it'), 'A1')).toEqual(GOT_IT);
    expect(await readShown(item('choice', { type: 'choice', recommended: 'approve' }), 'A1')).toEqual(CHOICE);
  });

  it('offers no answer on the row, but Open; a choice of the Board still says Review and a ferret’s choice neither', () => {
    const agenda = row(1, { type: 'agenda' });
    const board = row(2, { type: 'agenda', raiser: 'board', raisedBy: 'daemon' });
    expect(agendaInPlace(agenda, PAGE)).toBeUndefined();
    expect(opensFirst(agenda, PAGE)).toBe('Open');
    expect(opensFirst(board, PAGE)).toBe('Open');
    expect(opensFirst(board, CHOICE)).toBe('Review');
    expect(opensFirst(agenda, CHOICE)).toBeUndefined();
    expect(opensFirst(agenda, GOT_IT)).toBeUndefined();
    expect(opensFirst(row(3, { type: 'agenda', waiting: 'ferret' }), PAGE)).toBeUndefined();
  });

  it('is never answered by a tap: not from its own row, nor when a Got it became a to-do after it was drawn', async () => {
    const sent: unknown[] = [];
    await expect(replyToAgenda(item('todo', { type: 'got-it' }, sent), 'A1', PAGE)).rejects.toThrow(ROUND_CHANGED);
    await expect(replyToAgenda(item('todo', { type: 'got-it' }, sent), 'A1', GOT_IT)).rejects.toThrow(ROUND_CHANGED);
    expect(sent).toEqual([]);
  });
});

describe('an item with a page of a topic, answered on its row', () => {
  const PAGE: ShownRound = { type: 'page', etag: 'A1.v3' };
  const item = (type: string, action: unknown, tabs: unknown[], sent: unknown[] = []) =>
    clientOf(() => ({ etag: 'A1.v3', action, page: { type, tabs } }), sent);
  const OF_A_TOPIC = [
    { id: 'notes', title: 'Notes', body: 'x' },
    { id: 'garden', fromTopic: 'status' },
  ];
  const kinds = [
    ['got-it', { type: 'got-it' }, GOT_IT],
    ['choice', { type: 'choice', recommended: 'approve' }, CHOICE],
  ] as const;

  it('is opened while topics are off, for that page is hidden and only the item says so; on, it keeps its one tap', async () => {
    for (const [type, action, tap] of kinds) {
      expect(await readShown(item(type, action, OF_A_TOPIC), 'A1', true)).toEqual(PAGE);
      expect(await readShown(item(type, action, OF_A_TOPIC), 'A1', false)).toEqual(tap);
    }
  });

  it('keeps its one tap while topics are off when none of its pages is a topic’s', async () => {
    const own = [{ id: 'notes', title: 'Notes', body: 'x' }, { id: 'spec', fromWork: 'spec' }, null, 'odd'];
    for (const [type, action, tap] of kinds) {
      expect(await readShown(item(type, action, own), 'A1', true)).toEqual(tap);
      expect(await readShown(item(type, action, []), 'A1', true)).toEqual(tap);
    }
  });

  it('sends nothing when topics went off after its button was drawn, and answers while they are on', async () => {
    const sent: unknown[] = [];
    const client = item('got-it', { type: 'got-it' }, OF_A_TOPIC, sent);
    await expect(replyToAgenda(client, 'A1', GOT_IT, true)).rejects.toThrow(ROUND_CHANGED);
    expect(sent).toEqual([]);
    await replyToAgenda(client, 'A1', GOT_IT, false);
    expect(sent).toHaveLength(1);
  });
});

describe('a default that needs a typed word', () => {
  const guarded = (yes: string) =>
    clientOf(() => ({
      etag: 'A1.v3',
      action: { type: 'choice', recommended: 'approve' },
      request: { match: { yes, text: 'garden-plan' } },
    }));

  it('gives the row no button: the word is typed on the page; a default that needs none keeps its button', async () => {
    expect(await readShown(guarded('approve'), 'A1')).toBeUndefined();
    expect(await readShown(guarded('delete'), 'A1')).toEqual(CHOICE);
  });

  it('sends nothing when the word became needed after the row was drawn', async () => {
    await expect(replyToAgenda(guarded('approve'), 'A1', CHOICE)).rejects.toThrow(ROUND_CHANGED);
  });
});

describe('replying to the round the row showed', () => {
  it('answers a got-it with got-it, carrying the etag of the draw, under one request id', async () => {
    const sent: unknown[] = [];
    await replyToAgenda(
      clientOf(() => ({ etag: 'A1.v3', action: { type: 'got-it' } }), sent),
      'A1',
      GOT_IT,
    );
    expect(sent).toEqual([{ id: 'A1', body: { etag: 'A1.v3', reply: { type: 'got-it' } }, once: true }]);
  });

  it('answers a choice with the option the button stood for', async () => {
    const sent: unknown[] = [];
    await replyToAgenda(
      clientOf(() => ({ etag: 'A1.v3', action: { type: 'choice', recommended: 'approve' } }), sent),
      'A1',
      CHOICE,
    );
    expect(sent).toEqual([
      { id: 'A1', body: { etag: 'A1.v3', reply: { type: 'choice', choice: 'approve' } }, once: true },
    ]);
  });

  it('refuses, sending nothing, when the round became a choice the owner never saw (Got it shown)', async () => {
    const sent: unknown[] = [];
    const rewritten = clientOf(() => ({ etag: 'A1.v2', action: { type: 'choice', recommended: 'merge-now' } }), sent);
    await expect(replyToAgenda(rewritten, 'A1', { type: 'got-it', etag: 'A1.v1' })).rejects.toThrow(ROUND_CHANGED);
    // Even at the SAME etag, a round of another type is not the one shown.
    const sameEtag = clientOf(() => ({ etag: 'A1.v1', action: { type: 'choice', recommended: 'merge-now' } }), sent);
    await expect(replyToAgenda(sameEtag, 'A1', { type: 'got-it', etag: 'A1.v1' })).rejects.toThrow(ROUND_CHANGED);
    expect(sent).toEqual([]);
  });

  it('refuses, sending nothing, when the default changed (Use default shown for X, now Y) or the choice became a got-it', async () => {
    const sent: unknown[] = [];
    const shown: ShownRound = { type: 'choice', etag: 'A1.v1', recommended: 'X' };
    const other = clientOf(() => ({ etag: 'A1.v1', action: { type: 'choice', recommended: 'Y' } }), sent);
    await expect(replyToAgenda(other, 'A1', shown)).rejects.toThrow(ROUND_CHANGED);
    const gotIt = clientOf(() => ({ etag: 'A1.v1', action: { type: 'got-it' } }), sent);
    await expect(replyToAgenda(gotIt, 'A1', shown)).rejects.toThrow(ROUND_CHANGED);
    expect(sent).toEqual([]);
  });

  it('refuses when the round now needs its own page, or when the row has no round at all', async () => {
    const sent: unknown[] = [];
    const form = clientOf(() => ({ etag: 'A1.v3', action: { type: 'form' } }), sent);
    await expect(replyToAgenda(form, 'A1', GOT_IT)).rejects.toThrow(ROUND_CHANGED);
    await expect(
      replyToAgenda(
        clientOf(() => ({ etag: 'A1.v3', action: { type: 'got-it' } }), sent),
        'A1',
        undefined,
      ),
    ).rejects.toThrow(ROUND_CHANGED);
    expect(sent).toEqual([]);
  });

  it('refuses an answer that is not an agenda, and says what the machine said when it cannot be read', async () => {
    const client = clientOf(() => ({ nonsense: true }));
    await expect(replyToAgenda(client, 'A1', GOT_IT)).rejects.toThrow();
    const down = clientOf(() => {
      throw new Error('offline');
    });
    await expect(replyToAgenda(down, 'A1', GOT_IT)).rejects.toThrow('offline');
  });
});
