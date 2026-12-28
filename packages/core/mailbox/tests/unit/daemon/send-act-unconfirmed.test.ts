import { describe, expect, it } from 'bun:test';
import {
  SEND_UNCONFIRMED_CODE,
  SendNotReady,
  SendPending,
  SendRefused,
  SendRetypeWithheld,
  SendUnconfirmed,
} from '../../../contract/index.ts';
import { sendRoutes } from '../../../daemon/mailbox-api.ts';
import { refusalCode, sendActRefusal } from '../../../daemon/lib/send-refusals.ts';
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
