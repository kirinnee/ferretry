import { NoEffectError } from '@ferretry/kernel/contract';

/** What a verb that 5.0 removed answers: one status, one sentence, whatever the caller or the verb. */
const REMOVED_IN_5 = 'removed in 5.0';

/** The actions of the old board that no longer exist (the agenda app and old CLIs still send them until G1). */
export const GONE_ACTIONS = [
  'edit',
  'progress',
  'needs-info',
  'discuss',
  'surface',
  'rest',
  'log',
  'merge',
  'split',
] as const;

/** `410 Gone`: the verb is not coming back, so a client must not retry it. */
export function gone(what: string): never {
  throw new NoEffectError(410, `${what} ${REMOVED_IN_5}`, 'gone');
}
