import type { AgendaContextSession, AgendaFerretsContext } from '@ferretry/core-asks/contract/v2';
import { type FerretId, type FerretSummary, isBackground } from '../../contract/index.ts';
import type { FerretRegistry } from '../lib/registry/registry.ts';

/**
 * Ferrets' half of `agenda.context` (key `ferrets`): which ferrets exist and who started whom, read from the registry
 * the daemon already keeps. Asks reads it at each call to decide whether a ferret may raise an agenda item (a helper may
 * not) and where a notice lands, so every answer is the registry's own and none is a guess: an unknown ferret has no
 * lead, is not there, and answers no document.
 *
 * WHO STARTED WHOM comes from the registry's LINEAGE INDEX (`leadOf`, `known`), which holds a row for every ferret,
 * archived or not: a live helper of an archived lead keeps the lead Asks sees, so the helper limits and reach decisions
 * are the same before and after the lead left memory. An archived ferret's document is read by id (`archived`).
 *
 * `ready` resolves once the held records are loaded; a read before then would see no ferret.
 */
export function ferretsAgendaContext(
  registry: FerretRegistry,
  ready: () => Promise<void>,
  archived: (ferret: FerretId) => Promise<FerretSummary | undefined> = async () => undefined,
  typedIn?: AgendaFerretsContext['typedIn'],
): AgendaFerretsContext {
  const sessionOf = (record: {
    readonly id: FerretId;
    readonly parent?: FerretId;
    readonly provenance?: { readonly origin?: string };
    readonly mode?: 'auto' | 'interactive';
    readonly birth?: FerretSummary['birth'];
    readonly projectId?: string;
    readonly stateAt: string;
    readonly state: string;
  }): AgendaContextSession => ({
    id: record.id,
    ...(record.parent === undefined ? {} : { parent: record.parent }),
    ...(record.provenance === undefined ? {} : { origin: record.provenance.origin as never }),
    mode: record.mode ?? 'auto',
    background: isBackground(record as never),
    ...(record.projectId === undefined ? {} : { projectId: record.projectId as never }),
    updatedAt: record.stateAt,
    live: record.state !== 'stopped',
    // `stateAt` moves with the state alone, so on a stopped record it is the moment of its last stop.
    ...(record.state === 'stopped' ? { stoppedAt: record.stateAt } : {}),
  });
  /** A record read from the archive and stopped has ended for good; one the registry holds, however it rests, has not. */
  const fromArchive = (record: Parameters<typeof sessionOf>[0]): AgendaContextSession => ({
    ...sessionOf(record),
    ...(record.state === 'stopped' ? { ended: true as const } : {}),
  });
  return {
    has: async ferret => {
      await ready();
      return registry.known(ferret as never);
    },
    leadOf: async ferret => {
      await ready();
      return registry.leadOf(ferret as never);
    },
    // `fy send` addresses a ferret by its callsign, else by its id.
    addressOf: async ferret => {
      await ready();
      return registry.get(ferret as never)?.name ?? (await archived(ferret as never))?.name ?? ferret;
    },
    get: async ferret => {
      await ready();
      const held = registry.get(ferret as never);
      if (held !== undefined) return sessionOf(held as never);
      const record = await archived(ferret as never);
      return record === undefined ? undefined : fromArchive(record as never);
    },
    all: async () => {
      await ready();
      return registry.list().map(record => record.id);
    },
    ...(typedIn === undefined ? {} : { typedIn }),
  };
}
