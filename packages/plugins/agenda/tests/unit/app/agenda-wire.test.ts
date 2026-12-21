import { describe, expect, it } from 'bun:test';
import { AGENDA_ANSWER, AGENDA_ONE, MACHINE_AGENDA_ACT, SESSION_AGENDA_ACT } from '../../../app/lib/agenda-wire.ts';
import { ASK_LIST, ASK_ONE } from '../../../app/lib/ask-find.ts';
import { requestOf } from '../../support/app/call-from-fetch.ts';

describe('the agenda route keys', () => {
  it('name every route as the daemon serves it', () => {
    expect(requestOf(SESSION_AGENDA_ACT, { params: { ferretId: 's 1' } }).url).toEndWith('/v1/ferrets/s%201/agenda');
    expect(MACHINE_AGENDA_ACT).toBe('POST /v1/machine/agenda');
    expect(requestOf(AGENDA_ONE, { params: { id: 'A12' } }).url).toEndWith('/v1/agendas/A12');
    expect(requestOf(AGENDA_ANSWER, { params: { id: 'A12' } }).url).toEndWith('/v1/agendas/A12/answer');
    expect(requestOf(ASK_LIST, {}).url).toEndWith('/v1/agenda/asks');
    expect(requestOf(ASK_ONE, { params: { ask: 'A12' } }).url).toEndWith('/v1/agenda/asks/A12');
  });
});
