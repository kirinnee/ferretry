import { expect, test } from 'bun:test';
import { MACHINE_AGENDA_ID } from '../../../contract/index.ts';
import { thrower } from '../../../contract/testing/v2.ts';
import { answerOf } from '../../../daemon/adapters/asks-port.ts';
import { nextOwnerAnswerSequence, orderedOwnerAnswer } from '../../../daemon/lib/agenda/owner-answer-order.ts';
import { SerialQueue } from '../../../daemon/lib/agenda/serial-queue.ts';
import {
  agendaLedgerDocument,
  agendaSnapshot,
  applyAgendaCommandToSession,
  emptyAgendaLedger,
  parseAgendaLedger,
} from '../../../daemon/lib/agenda/state-machine.ts';
import type { AgendaLedgerRepository } from '../../../daemon/lib/agenda/service.ts';
import { agendaService } from './routes/support.ts';

const at = '2026-11-28T00:00:00.000Z';

test('owner order reserves durable machine ids across concurrent answers, restart and machine asks', async () => {
  let disk: string | undefined;
  const queue = new SerialQueue();
  const repository = (): AgendaLedgerRepository => ({
    read: async () => (disk === undefined ? null : parseAgendaLedger(JSON.parse(disk), MACHINE_AGENDA_ID)),
    transact: async (id, apply) =>
      queue.run(async () => {
        expect(id).toBe(MACHINE_AGENDA_ID);
        const mutation = apply(disk === undefined ? null : parseAgendaLedger(JSON.parse(disk), id));
        if (mutation.ok) disk = agendaLedgerDocument(mutation.ledger);
        return mutation;
      }),
  });
  expect(await Promise.all(Array.from({ length: 5 }, () => nextOwnerAnswerSequence(repository(), at)))).toEqual([
    1, 2, 3, 4, 5,
  ]);
  const ledger = (await repository().read(MACHINE_AGENDA_ID))!;
  const raised = applyAgendaCommandToSession(ledger, MACHINE_AGENDA_ID, {
    action: 'raise',
    actor: { kind: 'daemon', cause: 'system' },
    at,
    request: {
      source: 'question',
      sourceRef: 'standing:daemon:example',
      subject: 'A notice',
      why: 'For the owner',
      howToResolve: 'Done',
      kind: 'info',
      notice: true,
    },
  });
  expect(raised.ok).toBe(true);
  if (!raised.ok) throw new Error('machine notice did not land');
  disk = agendaLedgerDocument(raised.ledger);
  expect(await nextOwnerAnswerSequence(repository(), at)).toBe(7);
});

test('a failed durable reservation and an exhausted counter cannot assign an order', async () => {
  const refusal = { ok: false as const, error: { code: 'corrupt' as const, message: 'cannot commit' } };
  expect(await nextOwnerAnswerSequence({ read: async () => null, transact: async () => refusal }, at)).toEqual(refusal);
  // Awaited and asserted on, never `expect(promise).rejects`: Bun 1.4.4 does not credit the throwing line to coverage then.
  expect(
    await thrower(agendaService({ read: async () => null, transact: async () => refusal }).ownerAnswerBarrier()),
  ).toThrow('cannot commit');
  expect(
    await thrower(
      nextOwnerAnswerSequence(
        {
          read: async () => null,
          transact: async (_id, apply) =>
            apply({ ...emptyAgendaLedger(MACHINE_AGENDA_ID, at), nextId: Number.MAX_SAFE_INTEGER }),
        },
        at,
      ),
    ),
  ).toThrow('exhausted');
});

test('owner answer order survives board serialization and is exposed by the Asks contract', async () => {
  const raised = applyAgendaCommandToSession(null, 'lead', {
    action: 'raise',
    actor: { kind: 'daemon', cause: 'system' },
    at,
    request: {
      source: 'question',
      sourceRef: 'ask:create-spend:example',
      subject: 'Spend?',
      why: 'A paid call',
      howToResolve: 'Approve or reject',
      kind: 'permission',
      ask: { kind: 'permission' },
    },
  });
  if (!raised.ok) throw new Error('permission did not land');
  const answered = applyAgendaCommandToSession(orderedOwnerAnswer(raised.ledger, raised.item!.id, 42), 'lead', {
    action: 'answer',
    actor: { kind: 'human' },
    at,
    id: raised.item!.id,
    response: { kind: 'permission', decision: 'reject' },
  });
  const ordered = answered;
  if (!ordered.ok) throw new Error('answer did not land');
  const parsed = parseAgendaLedger(JSON.parse(agendaLedgerDocument(ordered.ledger)), 'lead')!;
  const item = agendaSnapshot(parsed).resolved[0]!;
  expect(item.answerSequence).toBe(42);
  expect(answerOf('lead', item)?.sequence).toBe(42);
  expect(ordered.snapshot.resolved[0]?.answerSequence).toBe(42);
  expect(orderedOwnerAnswer(raised.ledger, raised.item!.id, undefined)).toBe(raised.ledger);
  expect(orderedOwnerAnswer(null, undefined, 43)).toBeNull();
  expect(orderedOwnerAnswer(ordered.ledger, 'A99', 43)?.entries).toEqual(ordered.ledger.entries);
});

test('the owner-answer barrier is the next durable machine order, one more each time', async () => {
  let disk: string | undefined;
  const repository: AgendaLedgerRepository = {
    read: async () => (disk === undefined ? null : parseAgendaLedger(JSON.parse(disk), MACHINE_AGENDA_ID)),
    transact: async (id, apply) => {
      const mutation = apply(disk === undefined ? null : parseAgendaLedger(JSON.parse(disk), id));
      if (mutation.ok) disk = agendaLedgerDocument(mutation.ledger);
      return mutation;
    },
  };
  const service = agendaService(repository);
  expect(await service.ownerAnswerBarrier()).toBe(1);
  expect(await service.ownerAnswerBarrier()).toBe(2);
});
