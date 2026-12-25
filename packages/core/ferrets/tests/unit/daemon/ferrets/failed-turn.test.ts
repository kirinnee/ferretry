import { describe, expect, it } from 'bun:test';
import { LOGIN_ENDED_CODE } from '../../../../contract/index.ts';
import { failedTurnOf } from '../../../../daemon/lib/ferrets/prompt.ts';
import type { TranscriptEvent } from '../../../../daemon/lib/session/peers/transcript.ts';

/**
 * WHAT A FERRET'S NEWEST TURN FAILED ON (`FerretPrompt.failedTurn`): the one proof a reader that must go on after a failure
 * (the Warden) may type on. It is read from the transcript's tail by the two readers that set Ferrets' own status, so a turn
 * that ended any other way proves nothing, however the login file looks meanwhile.
 */
const AT = '2026-12-25T10:00:00.000Z';
const MS = Date.parse(AT);

const event = (kind: string, fields: object = {}, timestamp: string | undefined = AT): TranscriptEvent =>
  ({
    harness: 'codex',
    role: 'system',
    ...(timestamp === undefined ? {} : { timestamp }),
    kind,
    ...fields,
  }) as TranscriptEvent;
const turn = (state: 'started' | 'completed') => event('turn', { state });
const failed = (code: string, timestamp?: string, message = 'The turn could not go on.'): TranscriptEvent[] => [
  turn('started'),
  turn('completed'),
  event('error', { error: { message, code, recoverable: false } }, timestamp),
];
const message = (role: 'user' | 'assistant', text: string) =>
  event('message', { role, text, content: [{ type: 'text', text }] });

describe('failedTurnOf: the newest turn failed on a limit or an ended login, or it proves nothing', () => {
  it('a turn that ended NORMALLY with a question to the person proves nothing, whatever the login file says now', () => {
    // Arrange
    const tail = [turn('started'), message('assistant', 'Shall I delete the folder?'), turn('completed')];

    // Act + Assert
    expect(failedTurnOf(tail)).toBeUndefined();
  });

  it('names an ended login, with the time the harness wrote it', () => {
    expect(failedTurnOf(failed(LOGIN_ENDED_CODE, AT))).toEqual({ kind: 'login-ended', at: MS });
  });

  it('names a usage limit, with the time the harness wrote it', () => {
    expect(failedTurnOf(failed('usage_limit_exceeded', AT))).toEqual({ kind: 'limit', at: MS });
  });

  it('leaves the time out when the record carried none', () => {
    expect(failedTurnOf(failed(LOGIN_ENDED_CODE, ''))).toEqual({ kind: 'login-ended' });
  });

  it('proves nothing once a person wrote after the failure, an own turn began, or the agent spoke', () => {
    for (const later of [message('user', 'try again'), turn('started'), message('assistant', 'Back.')])
      expect(failedTurnOf([...failed(LOGIN_ENDED_CODE, AT), later])).toBeUndefined();
    for (const later of [message('user', 'try again'), turn('started')])
      expect(failedTurnOf([...failed('usage_limit_exceeded', AT), later])).toBeUndefined();
  });

  it('proves nothing for another failure, a limit of ONE model, a turn still running, or an empty tail', () => {
    expect(failedTurnOf(failed('other', AT, 'unexpected status 502 Bad Gateway'))).toBeUndefined();
    expect(failedTurnOf(failed('usage_limit_model', AT))).toBeUndefined();
    expect(failedTurnOf([turn('started')])).toBeUndefined();
    expect(failedTurnOf([])).toBeUndefined();
  });
});
