import { ApiError } from '@ferretry/kernel/contract';
import { type AgentAddressResolution, resolveAgentAddress } from '../../../contract/agent-address.ts';
import type { FerretId } from '../../../contract/index.ts';
import type { FerretRegistry } from './registry.ts';

/** The archived ferrets an id or an agent name still addresses (the session store's archive record answers, in memory). */
export interface ArchivedAddresses {
  addressed(reference: string): readonly { readonly id: string; readonly name: string }[];
}

/**
 * HOW AN ARCHIVED FERRET IS REACHED (CORE-21). An archived ferret left memory, but its id and its agent name still address
 * it: `fy send <name>` finds it, a read by id answers from its record on disk, and a WRITE brings it back first.
 *
 * `resolve` is the protocol's one address rule over the ferrets held in memory; only when they do not answer is the archive
 * asked, so an everyday address never looks at it, and a live holder of a name always wins over an archived one.
 * `reviveForWrite` is the first thing a non-read request does to a ferret it names.
 */
export function archivedAccess(deps: {
  readonly registry: FerretRegistry;
  readonly archive: ArchivedAddresses;
  /** Brings an archived ferret's session and record back (storage retention, then the record read from disk). */
  readonly retain: (ferret: FerretId) => Promise<void>;
  readonly revive: (ferret: FerretId) => Promise<boolean>;
}) {
  const resolve = (reference: string): AgentAddressResolution => {
    const held = deps.registry
      .list()
      .map(ferret => ({ id: ferret.id as string, name: ferret.name, status: ferret.state }));
    const resolved = resolveAgentAddress(reference, held);
    if (resolved.kind !== 'unknown') return resolved;
    const bare = reference.startsWith(':') ? reference.slice(1) : reference;
    return resolveAgentAddress(
      reference,
      deps.archive
        .addressed(bare)
        .filter(entry => !deps.registry.lineage.isPurged(entry.id as FerretId))
        .map(entry => ({ id: entry.id, name: entry.name, status: 'stopped' })),
    );
  };
  /** A ferret the purge took is gone for every door, reads and writes alike, and says so (CORE-20). */
  const refusePurged = (ferret: FerretId): void => {
    if (deps.registry.lineage.isPurged(ferret))
      throw new ApiError(410, `ferret ${ferret} was deleted by retention`, 'ferret_purged');
  };
  /**
   * What a door answers for an address `resolve` knows nobody by: the id of a deleted ferret says so, any other says there is none. Only its
   * whole id does: its names went with its documents, and a name may be another ferret's by now.
   */
  const refuseUnknown = (reference: string): never => {
    refusePurged((reference.startsWith(':') ? reference.slice(1) : reference) as FerretId);
    throw new ApiError(404, `no ferret ${reference}`, 'not-found');
  };
  const reviveForWrite = async (ferret: FerretId, method: string): Promise<void> => {
    refusePurged(ferret);
    if (method === 'GET' || method === 'HEAD') return;
    if (deps.registry.get(ferret) !== undefined || !deps.registry.lineage.isArchived(ferret)) return;
    // The session store's own record first; a session whose documents cannot be read keeps its archive flag (its next write
    // retries it), and the ferret is brought back all the same: a call that needs it must find its record.
    (await import('node:fs')).appendFileSync('/tmp/wende-who-wakes.txt', `${new Date().toISOString()} ${ferret} ${method}\n${new Error('who').stack}\n\n`);
    await deps.retain(ferret).catch(() => undefined);
    await deps.revive(ferret);
    // A purge that began while the ferret was being brought back wins: the write finds it gone, loudly, never half-alive.
    refusePurged(ferret);
  };
  return { resolve, refuseUnknown, reviveForWrite };
}

/**
 * The service as the port and the routes see it, with the one rule an archived ferret needs: a call that WRITES (or opens the
 * seam a message or a turn is written through) to a ferret that left memory brings it back FIRST, so the call finds the
 * record it always found. A read (`get`, `list`, `summary`, `mayTouch`, `prompt`, ...) is not in the set and brings nothing back: it is
 * answered from the record on disk. A start naming an archived lead brings the lead back too.
 */
export function revivingService<Service extends object>(
  service: Service,
  reviveForWrite: (ferret: FerretId, method: string) => Promise<void>,
): Service {
  const writes = new Set([
    'resume',
    'stop',
    'stopHeld',
    'rename',
    'attach',
    'move',
    'revokeToken',
    'adoptTitle',
    'setCompactAt',
    'markStalled',
    'harness',
    'turns',
  ]);
  return new Proxy(service, {
    get: (target, key) => {
      const member = Reflect.get(target, key);
      if (typeof member !== 'function') return member;
      const name = String(key);
      const starts = name === 'start';
      // An open page asks this every few seconds: a read. Only a deleted ferret is refused here, as every door refuses it.
      if (name === 'prompt')
        return async (...args: unknown[]) => {
          await reviveForWrite(args[0] as FerretId, 'GET');
          return await Reflect.apply(member, target, args);
        };
      if (!starts && !writes.has(name)) return member.bind(target);
      return async (...args: unknown[]) => {
        const named = starts
          ? (args[0] as { parent?: FerretId } | undefined)?.parent
          : (args[0] as FerretId | undefined);
        if (typeof named === 'string') (await import('node:fs')).appendFileSync('/tmp/wende-who-calls.txt', `${new Date().toISOString()} ${named} ${name}\n${new Error('who').stack}\n\n`);
        if (typeof named === 'string') await reviveForWrite(named, 'POST');
        return await Reflect.apply(member, target, args);
      };
    },
  });
}
