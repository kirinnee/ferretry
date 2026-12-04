/**
 * ONE ANSWER, ONCE (docs/agenda.md § One answer, once). A human's resolve or dismiss carries `x-fy-request-id`; the
 * daemon applies a request id once and answers a resend from the board's receipt. Today's guard — "the first answer
 * wins" — lifts the moment the ferret replies, so a late resend of the same answer used to be applied a second time.
 */
import { describe, it } from 'bun:test';
import { ownerStanding } from '@ferretry/core-gate/contract/testing';
import should from 'should';
import type { AgendaRepliesSubsystem } from '../../../../daemon/lib/agenda/index.ts';
import { RequestIdReusedError } from '../../../../daemon/lib/agenda/request-receipts.ts';
import { agendaRoutes } from '../../../../daemon/lib/routes/agenda.ts';
import {
  agendaService,
  agentIn,
  device,
  human,
  jsonBody,
  NO_HELD_REPLIES,
  type RequestOverrides,
  routeDispatcher,
} from './support.ts';

const RAISE = {
  action: 'add',
  title: 'Release unblock',
  subject: 'which base branch?',
  context: 'The work waits on this answer.',
  why: 'the ticket names two',
  premise: 'A ferret needs the owner.',
  howToResolve: 'name the branch to target',
  ask: { kind: 'multiple-choice', options: [{ label: 'main' }, { label: 'develop' }] },
} as const;

const choose = (choice: string) => ({ action: 'resolve', id: 'A1', response: { kind: 'multiple-choice', choice } });

const FERRET = { kind: 'agent', sessionId: 's1', name: null } as const;

/** A board (`s1`) with one open choice raised by its ferret, and the route in front of it. */
async function world() {
  const agenda = agendaService();
  const dispatch = routeDispatcher(agendaRoutes(agenda, NO_HELD_REPLIES));
  const send = async (body: unknown, as: RequestOverrides['headers'], requestId?: string) =>
    await dispatch({
      method: 'POST',
      path: '/v1/ferrets/s1/agenda',
      headers: requestId === undefined ? as : { ...as, 'x-fy-request-id': requestId },
      body: JSON.stringify(body),
      ...(requestId === undefined ? { withoutRequestId: true as const } : {}),
    });
  await send(RAISE, agentIn('s1'), 'raise-1');
  const item = async () => {
    const board = await agenda.list('s1');
    if (!board.ok) throw new Error('the board must read');
    const found = [...board.value.items, ...board.value.resolved].find(each => each.id === 'A1');
    if (found === undefined) throw new Error('A1 must be on the board');
    return found;
  };
  return { agenda, send, item };
}

describe('a human answer is applied once per request id', () => {
  it('should apply a late resend ONCE after the ferret has replied, and tell the resend what the first one did', async () => {
    // Arrange — the owner answers; the ferret replies (the first-answer guard lifts); the phone resends the same answer
    const { agenda, send, item } = await world();
    const first = await send(choose('main'), human, 'answer-1');
    await agenda.edit('s1', 'A1' as never, { questionAnswer: 'main it is' }, FERRET);
    const afterReply = await item();

    // Act
    const resent = await send(choose('main'), human, 'answer-1');

    // Assert — one apply: the item is exactly as the ferret's reply left it, and the resend got the board, marked
    should(first.status).equal(200);
    should(resent.status).equal(200);
    should(jsonBody(resent).replayed).equal(true);
    should(jsonBody(first)).not.have.property('replayed');
    should(await item()).deepEqual(afterReply);
    should(afterReply.infoRequests).equal(1);
    const shown = (
      jsonBody(resent).items as readonly { id: string; ownerAnswer?: { response?: { choice?: string } } }[]
    ).find(each => each.id === 'A1');
    should(shown?.ownerAnswer?.response?.choice).equal('main');
  });

  it('should refuse an answer that carries no request id, 400 missing_request_id, and apply nothing', async () => {
    // Arrange
    const { send, item } = await world();

    // Act
    const refused = await send(choose('main'), human);
    const dismissed = await send({ action: 'dismiss', id: 'A1' }, human);

    // Assert
    should(refused.status).equal(400);
    should(jsonBody(refused)).have.property('code', 'missing_request_id');
    should(dismissed.status).equal(400);
    should(jsonBody(dismissed)).have.property('code', 'missing_request_id');
    should((await item()).ownerAnswer).be.undefined();
  });

  it('should refuse an id that is not a usable id', async () => {
    // Arrange
    const { send } = await world();

    // Act
    const refused = await send(choose('main'), human, 'not an id!');

    // Assert
    should(refused.status).equal(400);
  });

  it('should refuse the same id with a different answer, 409 request_id_reused, never echoing the first answer', async () => {
    // Arrange
    const { send, item } = await world();
    await send(choose('main'), human, 'answer-1');
    const kept = await item();

    // Act
    const reused = await send(choose('develop'), human, 'answer-1');

    // Assert — a fixed sentence: neither answer, nor the note, nor the board is in it
    should(reused.status).equal(409);
    should(jsonBody(reused)).have.property('code', 'request_id_reused');
    should(Object.keys(jsonBody(reused)).sort()).deepEqual(['code', 'error']);
    should(reused.body).not.match(/main|develop|ownerAnswer|Release unblock/u);
    should(await item()).deepEqual(kept);
  });

  it('should refuse an id another caller used, 409, and give that caller nothing of the first answer', async () => {
    // Arrange — the owner at the host answered under an id a paired device now presents
    const { send, item } = await world();
    await send(choose('main'), human, 'shared-id');
    const kept = await item();

    // Act — the SAME words, from another caller
    const reused = await send(choose('main'), device('phone'), 'shared-id');

    // Assert
    should(reused.status).equal(409);
    should(jsonBody(reused)).have.property('code', 'request_id_reused');
    should(reused.body).not.match(/main|ownerAnswer|Release unblock/u);
    should(await item()).deepEqual(kept);
  });

  it('should replay, not refuse, the same host credential and request when only the client header changed', async () => {
    // Arrange — the host answered through `fy` (admin-cli); the retry reaches the daemon as the app (admin-ui)
    const { send, item } = await world();
    const first = await send(choose('main'), ownerStanding('cli'), 'answer-1');
    const kept = await item();

    // Act
    const resent = await send(choose('main'), ownerStanding('ui'), 'answer-1');

    // Assert
    should(first.status).equal(200);
    should(resent.status).equal(200);
    should(jsonBody(resent).replayed).equal(true);
    should(await item()).deepEqual(kept);
  });

  it('should refuse an id a second paired device presents after the first device used it', async () => {
    // Arrange
    const { send, item } = await world();
    await send(choose('main'), device('phone'), 'answer-1');
    const kept = await item();

    // Act
    const other = await send(choose('main'), device('tablet'), 'answer-1');
    const same = await send(choose('main'), device('phone'), 'answer-1');

    // Assert
    should(other.status).equal(409);
    should(jsonBody(other)).have.property('code', 'request_id_reused');
    should(same.status).equal(200);
    should(jsonBody(same).replayed).equal(true);
    should(await item()).deepEqual(kept);
  });

  it('should apply the same request arriving twice at once ONCE, and answer both', async () => {
    // Arrange
    const { send, item } = await world();

    // Act
    const [one, two] = await Promise.all([
      send(choose('main'), human, 'answer-1'),
      send(choose('main'), human, 'answer-1'),
    ]);

    // Assert
    should([one.status, two.status]).deepEqual([200, 200]);
    should([jsonBody(one).replayed, jsonBody(two).replayed].filter(Boolean)).have.length(1);
    should((await item()).infoRequests).equal(1);
  });

  it('should let a refused answer be sent again under the same id: nothing was applied, so nothing is remembered', async () => {
    // Arrange — A9 is no item on this board
    const { send, item } = await world();
    const refused = await send({ action: 'resolve', id: 'A9', response: choose('main').response }, human, 'answer-1');

    // Act — the same id, now for the real item
    const sent = await send(choose('main'), human, 'answer-1');

    // Assert
    should(refused.status).equal(404);
    should(sent.status).equal(200);
    should(jsonBody(sent)).not.have.property('replayed');
    should((await item()).ownerAnswer?.response).deepEqual({ kind: 'multiple-choice', choice: 'main' });
  });

  it('should require the id of Send now too, since the resend of one is harmless but the client always sends it', async () => {
    // Arrange
    const agenda = agendaService();
    const dispatch = routeDispatcher(agendaRoutes(agenda, NO_HELD_REPLIES));
    const call = (withId: boolean) =>
      dispatch({
        method: 'POST',
        path: '/v1/ferrets/s1/agenda/replies',
        headers: human,
        body: '{}',
        ...(withId ? {} : { withoutRequestId: true as const }),
      });

    // Act
    const without = await call(false);
    const withId = await call(true);

    // Assert
    should(without.status).equal(400);
    should(jsonBody(without)).have.property('code', 'missing_request_id');
    should(withId.status).equal(200);
  });

  it('should hand Send now its request, and tell a resend it was a replay, and another caller 409', async () => {
    // Arrange — an outbox that takes each id once for the caller that first used it
    const taken = new Map<string, string>();
    const replies: AgendaRepliesSubsystem = {
      ...NO_HELD_REPLIES,
      sendNow: async (_session, request) => {
        if (request === undefined) return undefined;
        const key = taken.get(request.id);
        if (key === undefined) {
          taken.set(request.id, request.key);
          return undefined;
        }
        if (key !== request.key) throw new RequestIdReusedError();
        return 'replayed';
      },
    };
    const dispatch = routeDispatcher(agendaRoutes(agendaService(), replies));
    const call = async (as: RequestOverrides['headers'], id: string) =>
      await dispatch({
        method: 'POST',
        path: '/v1/ferrets/s1/agenda/replies',
        headers: { ...as, 'x-fy-request-id': id },
        body: '{}',
      });

    // Act
    const first = await call(human, 'send-1');
    const resent = await call(ownerStanding('ui'), 'send-1');
    const other = await call(device('phone'), 'send-1');

    // Assert
    should(first.status).equal(200);
    should(jsonBody(first)).not.have.property('replayed');
    should(jsonBody(resent).replayed).equal(true);
    should(other.status).equal(409);
    should(jsonBody(other)).have.property('code', 'request_id_reused');
  });

  it('should not ask a ferret for an id: the guard is for the human’s answer', async () => {
    // Arrange
    const { send } = await world();

    // Act — a ferret edits its own item with no id at all
    const edited = await send({ action: 'edit', id: 'A1', subject: 'which base branch, really?' }, agentIn('s1'));

    // Assert
    should(edited.status).equal(200);
  });
});
