import { describe, expect, it } from 'bun:test';
import {
  SEND_UNCONFIRMED_CODE,
  SendNotReady,
  SendDraftRefused,
  SendPending,
  SendRefused,
  SendRetypeWithheld,
  SendUnconfirmed,
} from '../../../contract/index.ts';
import { sendRoutes } from '../../../daemon/mailbox-api.ts';
import { ApiError } from '@ferretry/kernel/contract';
import { actRefusal, refusalCode, sendActRefusal, sendRefusal } from '../../../daemon/lib/send-refusals.ts';
import { SessionSendError } from '../../../daemon/lib/delivery/mounts/session-send.ts';
import { refusalOf } from '../../support/mount-call.ts';

const SENDS = '/v1/ferrets/:ferretId/sends/:sendId';
const TARGET = { ferretId: 'f1', sendId: 's-7' };
const WORDS = "the message was typed into the agent's box, but the agent has not shown it there yet";

/** The send half reduced to the acts on a send, each of which throws `failure`. */
const routesThrowing = (failure: unknown) => {
  const act = async (): Promise<never> => {
    throw failure;
  };
  const send = {
    sendActs: { reattempt: act, cancel: act, submit: act, resolveDraft: act, resubmitStuck: act },
  };
  return sendRoutes({ send, queue: {}, ledger: {} } as never, undefined);
};

describe('every act on a send (retry, Send it, Clear it) answers an unconfirmed send as the first send does', () => {
  it('maps it to the one 409 word with the send’s id, and to nothing a person cannot act on', () => {
    const caught = (() => {
      try {
        return sendActRefusal(new SendUnconfirmed(WORDS, 's-7'));
      } catch (error) {
        return error;
      }
    })();
    expect(caught).toBeInstanceOf(SessionSendError);
    expect(refusalCode(caught)).toBe(SEND_UNCONFIRMED_CODE);
    expect((caught as SessionSendError).sendId).toBe('s-7');
  });

  for (const [name, path, body] of [
    ['retry', `${SENDS}/retry`, {}],
    ['Clear it', `${SENDS}/cancel`, {}],
    ['Send it', `${SENDS}/enter`, {}],
  ] as const)
    it(`the route of ${name} answers 409 ${SEND_UNCONFIRMED_CODE} with the id, never 500`, async () => {
      const routes = routesThrowing(new SendUnconfirmed(WORDS, 's-7'));
      const refusal = await refusalOf(routes, 'POST', path, { params: TARGET, body });
      expect(refusal.status).toBe(409);
      expect(refusal.code).toBe(SEND_UNCONFIRMED_CODE);
      expect(refusal.extra).toEqual({ sendId: 's-7' });
      expect(refusal.message).toBe(WORDS);
    });

  it('every other refusal of the service stays a refusal a person can read, none falls through to a 500', async () => {
    for (const failure of [
      new SendRefused('refused words'),
      new SendRetypeWithheld('withheld words', 'busy' as never),
      new SendPending('launching words'),
      new SendNotReady('not ready words', 'busy' as never),
    ]) {
      const refusal = await refusalOf(routesThrowing(failure), 'POST', `${SENDS}/retry`, {
        params: TARGET,
        body: {},
      });
      expect(refusal.status, failure.name).not.toBe(500);
      expect(refusal.message, failure.name).toContain('words');
    }
  });
});

describe('the words every refusal of a send act answers with', () => {
  const caught = (run: () => never): unknown => {
    try {
      return run();
    } catch (error) {
      return error;
    }
  };

  it('names the code of each kind: the route’s own, a draft in the way, and the word of each failure', () => {
    expect(refusalCode(new ApiError(409, 'words', 'route_code'))).toBe('route_code');
    expect(refusalCode(new ApiError(409, 'words'))).toBe('send_refused');
    expect(refusalCode(new TypeError('boom'))).toBe('send_refused');
    expect(refusalCode(new SessionSendError('refused', 'words', 'my draft'))).toBe('composer_occupied');
    for (const [failure, code] of [
      ['invalid', 'invalid'],
      ['not_found', 'not_found'],
      ['refused', 'send_refused'],
      ['pending', 'session_launching'],
      ['unconfirmed', 'send_unconfirmed'],
      ['failed', 'session_send_failed'],
    ] as const)
      expect(refusalCode(new SessionSendError(failure, 'words')), failure).toBe(code);
    expect(refusalCode(new SessionSendError('nothing' as never, 'words'))).toBe('send_refused');
  });

  it('answers an act’s refusal as the code and the words, from an error or from a bare value', () => {
    expect(actRefusal(new SendRefused('refused words'))).toEqual({ code: 'send_refused', message: 'refused words' });
    expect(actRefusal('plain words')).toEqual({ code: 'send_refused', message: 'plain words' });
  });

  it('restates the session layer’s refusals, a launch in flight as pending and a draft in the way with its text', () => {
    const refused = caught(() => sendRefusal(new SendRefused('refused words')));
    expect((refused as SessionSendError).failure).toBe('refused');
    const pending = caught(() => sendActRefusal(new SendPending('launching words')));
    expect((pending as SessionSendError).failure).toBe('pending');
    const drafted = caught(() => sendActRefusal(new SendDraftRefused('draft words', 'my draft')));
    expect((drafted as SessionSendError).draft).toBe('my draft');
    expect(caught(() => sendActRefusal(new TypeError('boom')))).toBeInstanceOf(TypeError);
  });
});
