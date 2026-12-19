import type { Log } from '@ferretry/kernel/contract';
import type { SessionId } from '../../lib/session-id.ts';

/**
 * The sessions an `append` was refused for because they do not exist (no config, no state, no journal: removed, or
 * never made). The refusal is an ANSWER (`undefined`), never a throw and never a created folder: an append that made
 * the folder left a journal with no config, and a later walk of every session met it. A loop that notes an event on
 * each of many sessions must go on to the next, so each session is said once in the log and the loop is not told twice.
 */
export class RefusedAppends {
  private readonly told = new Set<SessionId>();

  /** Says `id` once, to `log`; always answers `undefined`, the refusal. */
  say(log: Log, id: SessionId, type: string): undefined {
    if (this.told.has(id)) return undefined;
    this.told.add(id);
    log.warn('an event was not appended: the session does not exist', { session: id, type });
    return undefined;
  }
}
