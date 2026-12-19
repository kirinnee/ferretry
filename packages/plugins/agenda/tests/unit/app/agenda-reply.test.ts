/** AN AGENDA ANSWERED ON ITS ROW: which agendas offer a button, and the one reply it sends. */

import { describe, expect, it } from 'bun:test';
import { agendaInPlace, replyToAgenda } from '../../../app/lib/agenda-reply.ts';
import type { AgendaCall } from '../../../app/lib/agenda-call.ts';
import { row } from '../../support/app/ask-world.ts';

describe('the button an agenda row offers', () => {
  it('is Got it for a got-it, Use default for a choice, and nothing for a form, a later or an unknown action', () => {
    const agenda = row(1, { type: 'agenda' });
    expect(agendaInPlace(agenda, 'got-it')).toEqual({ label: 'Got it' });
    expect(agendaInPlace(agenda, 'choice')).toEqual({ label: 'Use default' });
    expect(agendaInPlace(agenda, 'form')).toBeUndefined();
    expect(agendaInPlace(agenda, 'later')).toBeUndefined();
    expect(agendaInPlace(agenda, undefined)).toBeUndefined();
  });

  it('is nothing for a row that is not an open agenda on the owner’s turn', () => {
    expect(agendaInPlace(row(1, { type: 'task' }), 'got-it')).toBeUndefined();
    expect(agendaInPlace(row(2, { type: 'agenda', state: 'answered' }), 'got-it')).toBeUndefined();
    expect(agendaInPlace(row(3, { type: 'agenda', waiting: 'ferret' }), 'got-it')).toBeUndefined();
  });
});

const clientOf = (action: unknown, sent: unknown[] = []): AgendaCall =>
  ({
    call: async (
      route: string,
      init?: { params?: { id?: string }; body?: unknown; headers?: Record<string, string> },
    ) => {
      if (route === 'GET /v1/agendas/:id') return { etag: 'A1.v3', action };
      expect(route).toBe('POST /v1/agendas/:id/answer');
      sent.push({ id: init?.params?.id, body: init?.body, once: init?.headers?.['x-fy-request-id'] !== undefined });
      return { answered: true };
    },
  }) as unknown as AgendaCall;

describe('replying to an agenda', () => {
  it('answers a got-it with got-it, carrying the etag it read, under one request id', async () => {
    const sent: unknown[] = [];
    await replyToAgenda(clientOf({ type: 'got-it' }, sent), 'A1');
    expect(sent).toEqual([{ id: 'A1', body: { etag: 'A1.v3', reply: { type: 'got-it' } }, once: true }]);
  });

  it('answers a choice with the option its writer recommended', async () => {
    const sent: unknown[] = [];
    await replyToAgenda(clientOf({ type: 'choice', recommended: 'approve' }, sent), 'A1');
    expect(sent).toEqual([
      { id: 'A1', body: { etag: 'A1.v3', reply: { type: 'choice', choice: 'approve' } }, once: true },
    ]);
  });

  it('refuses, and sends nothing, for an action it cannot answer without words', async () => {
    const sent: unknown[] = [];
    await expect(replyToAgenda(clientOf({ type: 'form' }, sent), 'A1')).rejects.toThrow('own page');
    await expect(replyToAgenda(clientOf({ type: 'choice' }, sent), 'A1')).rejects.toThrow('own page');
    expect(sent).toEqual([]);
  });

  it('refuses an answer that is not an agenda', async () => {
    const client = { call: async () => ({ nonsense: true }) } as unknown as AgendaCall;
    await expect(replyToAgenda(client, 'A1')).rejects.toThrow();
  });
});
