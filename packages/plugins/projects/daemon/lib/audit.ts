import { type AuditActor, ferretOf } from '@ferretry/core-gate/contract';
import type { CallContext } from '@ferretry/kernel/contract';

/** Who the log says did it: from the credential admission derived, never from the request. */
export function actorOf(call: CallContext): AuditActor {
  const credential = (call as { credential?: { tokenClass: string; principal?: { holder: string } } }).credential;
  if (credential === undefined) return { kind: 'anonymous' };
  if (credential.tokenClass === 'device' && credential.principal !== undefined)
    return { kind: 'device', deviceId: credential.principal.holder };
  return credential.tokenClass === 'warden' ? { kind: 'warden' } : { kind: 'host' };
}

/** The ferret behind a line its own credential caused, for the detail: the kind alone would read as the person at this machine. */
export function byFerret(call: CallContext): { readonly by: 'agent'; readonly ferret: string } | undefined {
  const ferret = ferretOf(call);
  return ferret === undefined ? undefined : { by: 'agent', ferret };
}

/** One audit line is one line of text: a path is cut from the front and stripped of anything that is not printable. */
export const auditText = (value: string): string =>
  [...value]
    .filter(character => !/[\p{Cc}\p{Cf}]/u.test(character))
    .join('')
    .slice(-160);
