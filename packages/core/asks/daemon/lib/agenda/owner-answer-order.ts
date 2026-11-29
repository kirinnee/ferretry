import { MACHINE_AGENDA_ID } from '../protocol/agenda.ts';
import type { AgendaLedgerRepository } from './service.ts';
import { agendaSnapshot, emptyAgendaLedger, type AgendaLedger, type AgendaMutation } from './state-machine.ts';

/** Reserve an id from the existing machine ledger before answering. Gaps are safe; reuse after a crash is not. */
export async function nextOwnerAnswerSequence(
  repository: AgendaLedgerRepository,
  at: string,
): Promise<number | Extract<AgendaMutation, { ok: false }>> {
  const reserved = await repository.transact(MACHINE_AGENDA_ID, current => {
    const ledger = current ?? emptyAgendaLedger(MACHINE_AGENDA_ID, at);
    const nextId = ledger.nextId + 1;
    if (!Number.isSafeInteger(nextId)) throw new Error('the owner answer sequence is exhausted');
    const next = { ...ledger, nextId };
    return { ok: true, changed: true, change: 'unchanged', ledger: next, snapshot: agendaSnapshot(next) };
  });
  if (!reserved.ok) return reserved;
  return reserved.ledger.nextId - 1;
}

/** Stamp before reducing, so the ordinary fitting, validation, archive and board commit include the answer's order. */
export function orderedOwnerAnswer(
  ledger: AgendaLedger | null,
  id: string | undefined,
  sequence: number | undefined,
): AgendaLedger | null {
  if (ledger === null || sequence === undefined) return ledger;
  return {
    ...ledger,
    entries: ledger.entries.map(entry =>
      entry.lifecycle === 'active' && entry.item.id === id
        ? { ...entry, item: { ...entry.item, answerSequence: sequence } }
        : entry,
    ),
  };
}
