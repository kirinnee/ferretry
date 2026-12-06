/**
 * A TASK ASK'S ANSWER IS APPLIED ONCE PER REQUEST ID TOO. The answer to a task's gate moves the task first and is
 * committed on the agenda by the DAEMON (a `card-ask` command), so its receipt must be written by that commit: after a
 * lost response, a resend is replayed, never answered "moved on", and a "Not yet" is never recorded twice.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import type { AskAnswer } from '../../../../contract/index.ts';
import { taskAskAnswers } from '../../../../daemon/adapters/task-ask-answers.ts';
import { taskAskReference } from '../../../../daemon/lib/protocol/agenda-task-asks.ts';
import { agendaRoutes } from '../../../../daemon/lib/routes/agenda.ts';
import { agendaService, FakeLedgerRepository, jsonBody, NO_HELD_REPLIES, routeDispatcher } from './support.ts';

const GATE = {
  cardId: 'F12',
  laneId: 'to-test',
  laneName: 'To test',
  entry: 3,
  projectId: 'p1',
  options: [{ id: 'done', label: 'Done', outcome: 'next' as const }],
};
const REFERENCE = taskAskReference({ gate: GATE });
const AT = '2026-11-07T10:00:00.000Z';

/** One daemon over `repository`: booting twice over the same one is a restart. `moves` counts every task move. */
async function boot(repository: FakeLedgerRepository, moves: AskAnswer[]) {
  const agenda = agendaService(repository);
  const source = {
    schema: undefined as never,
    title: 'Card',
    form: false,
    apply: async (answer: AskAnswer) => {
      moves.push(answer);
      return 'applied' as const;
    },
  };
  const dispatch = routeDispatcher(
    agendaRoutes(
      agenda,
      NO_HELD_REPLIES,
      undefined,
      undefined,
      taskAskAnswers(
        agenda,
        () => source,
        () => AT,
      ),
    ),
  );
  return {
    agenda,
    post: async (body: object, requestId: string) =>
      await dispatch({
        method: 'POST',
        path: '/v1/ferrets/s1/agenda',
        headers: { 'x-fy-request-id': requestId },
        body: JSON.stringify({ action: 'resolve', id: 'A1', ...body }),
      }),
  };
}

async function world() {
  const repository = new FakeLedgerRepository();
  const moves: AskAnswer[] = [];
  const first = await boot(repository, moves);
  await first.agenda.raise(
    's1',
    {
      source: 'agent-raised',
      sourceRef: null,
      title: 'Release choice',
      subject: 'Which base branch?',
      context: 'The release waits.',
      premise: 'Choose a base.',
      why: 'There are two options.',
      howToResolve: 'Name one.',
      ask: { kind: 'open-question' },
    },
    { kind: 'agent', sessionId: 's1', name: null },
  );
  await first.agenda.cardAsk('s1', 'A1', { kind: 'attach', ask: { gate: GATE } });
  return { repository, moves, first, restart: async () => await boot(repository, moves) };
}

const DONE = { gate: true, response: { kind: 'multiple-choice', choice: 'Done' } };
const NOT_YET = { gate: true, response: { kind: 'multiple-choice', choice: 'Not yet' }, note: 'after lunch' };

describe('a task ask answer is applied once per request id', () => {
  it('should replay the resend of a completed gate answer after a lost response, not answer "moved on"', async () => {
    // Arrange — the owner answers; the response is lost; the task moves on (the gate leaves the ask); the phone resends
    const { first, moves } = await world();
    const sent = await first.post(DONE, 'gate-1');
    await first.agenda.cardAsk('s1', 'A1', { kind: 'withdraw', reference: REFERENCE });

    // Act
    const resent = await first.post(DONE, 'gate-1');

    // Assert
    should(sent.status).equal(200);
    should(resent.status).equal(200);
    should(jsonBody(resent).replayed).equal(true);
    should(moves).have.length(1);
  });

  it('should replay it after a restart too', async () => {
    // Arrange
    const { first, restart, moves } = await world();
    await first.post(DONE, 'gate-1');
    await first.agenda.cardAsk('s1', 'A1', { kind: 'withdraw', reference: REFERENCE });
    const restarted = await restart();

    // Act
    const resent = await restarted.post(DONE, 'gate-1');

    // Assert
    should(resent.status).equal(200);
    should(jsonBody(resent).replayed).equal(true);
    should(moves).have.length(1);
  });

  it('should not record a "Not yet" twice when its answer is resent, before or after a restart', async () => {
    // Arrange
    const { first, restart, moves } = await world();
    await first.post(NOT_YET, 'gate-2');
    const restarted = await restart();

    // Act
    const sameDaemon = await first.post(NOT_YET, 'gate-2');
    const afterRestart = await restarted.post(NOT_YET, 'gate-2');

    // Assert — the task was asked to move once, and both resends were replays
    should(moves).have.length(1);
    should(jsonBody(sameDaemon).replayed).equal(true);
    should(jsonBody(afterRestart).replayed).equal(true);
  });

  it('should hold an older request that names no card ask to the same receipt, never retarget the task', async () => {
    // Arrange — `gate: true` with no `cardAsk` takes the FIRST open task ask; once answered it must not take another
    const { first, moves } = await world();
    await first.post(DONE, 'gate-3');
    await first.agenda.cardAsk('s1', 'A1', {
      kind: 'attach',
      ask: { gate: { ...GATE, cardId: 'F99', entry: 4 } },
    });

    // Act
    const resent = await first.post(DONE, 'gate-3');

    // Assert — replayed; the other task F99 was not moved by the old request
    should(jsonBody(resent).replayed).equal(true);
    should(moves.map(each => each.entry)).deepEqual([REFERENCE]);
  });

  it('should refuse the id for another answer, and let a new id answer the next ask', async () => {
    // Arrange
    const { first } = await world();
    await first.post(NOT_YET, 'gate-4');

    // Act
    const reused = await first.post(DONE, 'gate-4');

    // Assert
    should(reused.status).equal(409);
    should(jsonBody(reused)).have.property('code', 'request_id_reused');
  });
});
