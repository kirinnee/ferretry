import type { AgendaBoardContext } from '@ferretry/core-asks/contract/v2';
import type { TaskRef } from '../../contract/refs.ts';

/** What Board's half of the agenda context reads, from the world Board already built. */
export interface BoardAgendaContextSources {
  /** The task a ferret works on (`config.focusTask`); `null` for none. */
  readonly focusOf: (ferret: string) => Promise<TaskRef | null>;
}

/** Board's half of `agenda.context:board`: the agenda's focus task (docs/agenda.md). */
export function boardAgendaContext(sources: BoardAgendaContextSources): AgendaBoardContext {
  return { focusOf: async ferret => await sources.focusOf(ferret) };
}
// preflight smoke
