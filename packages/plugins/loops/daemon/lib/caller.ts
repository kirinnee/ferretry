/**
 * WHO IS CALLING a loop route, from the SERVER-DERIVED actor and credential, never from the body (the board's rule,
 * `board/daemon/routes/http.ts`). A ferret is its own bearer: such a caller is never the owner whatever its headers say. The
 * owner is the human's own `fy` or app (`admin-cli`, `admin-ui`) or a paired device. Anything else (a warden, an agent with
 * no ferret to name) is refused, never guessed at.
 */
import { ApiError, type CallContext } from '@ferretry/kernel/contract';
import { callerIsAgent, parseActor } from '@ferretry/core-gate/contract';

export type LoopCaller = { readonly kind: 'owner' } | { readonly kind: 'ferret'; readonly ferret: string };

export const loopCaller = (call: Pick<CallContext, 'actor' | 'credential'>): LoopCaller => {
  const credential = call.credential;
  if (credential?.tokenClass === 'ferret') return { kind: 'ferret', ferret: credential.ferret };
  const parsed = parseActor(call.actor ?? '');
  if (callerIsAgent(credential, call.actor)) {
    if (parsed.kind === 'ferret' && parsed.id !== undefined && parsed.id !== '')
      return { kind: 'ferret', ferret: parsed.id };
    throw new ApiError(403, 'an agent changes loops only from its own ferret', 'forbidden');
  }
  if (parsed.kind === 'admin-cli' || parsed.kind === 'admin-ui') return { kind: 'owner' };
  if (credential?.tokenClass === 'device' || (parsed.kind === 'device' && parsed.id !== undefined && parsed.id !== ''))
    return { kind: 'owner' };
  throw new ApiError(403, 'only a ferret in its own pane or the owner may change a loop', 'forbidden');
};

/** The name a caller's requests are filed under (`requests` is exactly-once PER caller) and a loop's `creator` column. */
export const callerKey = (caller: LoopCaller): string => (caller.kind === 'owner' ? 'owner' : caller.ferret);
