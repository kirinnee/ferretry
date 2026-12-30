import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { ArchiveKeepSource } from '@ferretry/core-ferrets/contract';

/**
 * Agenda's half of `session.archive-keeps`: whether a ferret still has an ask that is open — an unanswered ask, a parked
 * one and an open notice alike.
 *
 * Today's rule (fyd.ts `hasOpenAgendaItem`), asked of v2: one open row about the ferret (`limit: 1`) is enough.
 *
 * FAIL SAFE, because the answer gates archiving: a read that fails REJECTS, and Ferrets reads a rejection as "the agenda
 * is unreadable" and keeps that ferret live.
 */
export const agendaArchiveKeeps = (asks: Pick<AsksApiV2, 'find'>): ArchiveKeepSource => ({
  kind: 'agenda',
  hasOpenItem: async ferret => {
    const page = await asks.find({ in: `ferret:${ferret}`, state: ['open'], limit: 1 });
    return page.rows.length > 0;
  },
});
