/** AN AGENDA ANSWERED ON ITS ROW: the round a button is drawn for, which agendas offer one, and the one reply it sends. */

import { describe, expect, it } from 'bun:test';
import { agendaInPlace, opensFirst, readShown, shownReply, type ShownRound } from '../../../app/lib/agenda-reply.ts';
import type { AgendaCall } from '../../../app/lib/agenda-call.ts';
import { withMatch } from '../../../app/lib/agenda-round.ts';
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
});

describe('a default that an older computer asks a word for', () => {
  const guarded = (yes: string) =>
    clientOf(() => ({
      etag: 'A1.v3',
      action: { type: 'choice', recommended: 'approve' },
      request: { match: { yes, text: 'garden-plan' } },
    }));

  it('is one press on its row as every other, and the word goes with it by itself', async () => {
    const agenda = row(1, { type: 'agenda' });
    for (const [yes, sent] of [
      ['approve', { type: 'choice', choice: 'approve', match: 'garden-plan' }],
      ['delete', { type: 'choice', choice: 'approve' }],
    ] as const) {
      const shown = await readShown(guarded(yes), 'A1');
      expect(agendaInPlace(agenda, shown)).toEqual({ label: 'Use default' });
      const given = shownReply(shown);
      if (given === undefined) throw new Error('no reply stands for the button');
      expect(withMatch(given.round, given.reply)).toEqual(sent);
    }
  });
});

describe('the reply a row’s button stands for', () => {
  it('is what the button showed, under the etag it was drawn for', () => {
    expect(shownReply(GOT_IT)).toEqual({ round: { etag: 'A1.v3' }, reply: { type: 'got-it' } });
    expect(shownReply(CHOICE)).toEqual({ round: { etag: 'A1.v3' }, reply: { type: 'choice', choice: 'approve' } });
  });

  it('is nothing for an item answered on its own page, or a row with no round', () => {
    expect(shownReply({ type: 'page', etag: 'A1.v3' })).toBeUndefined();
    expect(shownReply(undefined)).toBeUndefined();
  });
});
