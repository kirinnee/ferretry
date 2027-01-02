import { ferretOf } from '@ferretry/core-gate/contract';
import { callerIsAgent } from '../lib/ferrets/launch-origin.ts';
import type { CallContext } from '@ferretry/kernel/contract';
import type { CauseActor } from '../../contract/causes.ts';
import { type FerretId, type ScriptName, TerminalRoots } from '../../contract/index.ts';
import { scriptBehind } from '../lib/ferrets/script-behind.ts';
import { typedIn } from '../lib/ferrets/typed-in.ts';
import type { FerretsContext } from './types.ts';
import type { ResumeActor } from '../lib/session/resume/types.ts';
import type { TagSetter } from '../lib/ferret-tags/index.ts';

/** The code an agent asking for a ferret that is not its own, or its helper's, is refused with (today's). */
export const NOT_OWN_FERRET_CODE = 'not_own_session';

/**
 * The ferret behind a call, from Gate's standing (`ferretOf`, today's `agentSessionOf`): a ferret's own token, or the
 * admin token with a ferret named in `x-ferretry-session-id` (the call's actor is then that ferret's). `undefined` for a
 * person (the admin token with no ferret behind it, a device) and for the Warden, which acts as no ferret.
 */
export function callerFerret(call: CallContext): FerretId | undefined {
  return ferretOf(call);
}

/** The ferret in whose terminal a call was typed ({@link typedIn}), looked up in the terminals as they are at that moment. */
export const typistOf =
  ({ kernel, hooks }: Pick<FerretsContext, 'kernel' | 'hooks'>) =>
  async (call: CallContext): Promise<string | undefined> =>
    await typedIn(call, {
      daemonId: kernel.identity.daemonId,
      handOf: hooks.contributions(TerminalRoots).find(entry => entry.item.handOf !== undefined)?.item.handOf,
    });

/** Whose script made a call that names no ferret, looked up in the terminals and the records as they are at that moment ({@link scriptBehind}). */
export const scriptsOf = ({
  kernel,
  hooks,
  registry,
}: Pick<FerretsContext, 'kernel' | 'hooks' | 'registry'>): ((call: CallContext) => Promise<ScriptName | undefined>) =>
  scriptBehind({
    typedIn: typistOf({ kernel, hooks }),
    nameOf: id => registry.get(id as FerretId)?.name,
  });

/** Whether the Warden's own token made the call: it acts as no ferret, so it must never be read as a person. */
export function callerIsWarden(call: CallContext): boolean {
  return call.credential?.tokenClass === 'warden';
}

/**
 * Who asked for a resume, for the author recorded beside its turn document (today's `resumeTurnAuthor` input):
 * ATTRIBUTION only, never authority, which the route has already decided. The warden is the Warden; a ferret's token,
 * or the admin token with a ferret behind it, is a peer ferret; a device and the admin UI or CLI are the owner.
 */
export function resumeActorOf(call: CallContext): ResumeActor {
  const credential = call.credential;
  if (credential?.tokenClass === 'warden') return 'warden';
  if (credential?.tokenClass === 'ferret' || callerFerret(call) !== undefined) return 'peer';
  if (credential?.tokenClass === 'device') return 'device';
  if (call.actor === 'admin-cli' || call.actor === 'admin-ui') return call.actor;
  return 'unknown';
}

/**
 * Who a tag on this call is set BY, kept with the tag: an agent (naming its ferret when it has one), the device that asked, or
 * the host. From Gate's standing alone, never from the request: a tag says for good whether a person set it.
 */
export function tagSetterOf(call: CallContext): TagSetter {
  const { credential } = call;
  if (!callerIsAgent(call)) {
    if (credential?.tokenClass === 'device') return { by: 'device', device: credential.principal.holder };
    if (credential?.tokenClass === 'admin') return { by: 'host' };
  }
  // Every other caller (a connector, one Gate says nothing of) is not proved to be a person.
  const ferret = callerFerret(call);
  return { by: 'agent', ...(ferret === undefined ? {} : { ferret }) };
}

/**
 * Who a stop on this call is BY, for the cause written before it: the Warden's own token is the Warden, a ferret (its
 * own token, or the admin token with a ferret behind it) is that ferret, and anyone else, a person or a device of theirs,
 * is the owner, and an agent with no ferret behind it (an admin token acting as one) is the daemon's own, never the
 * owner. Decided from Gate's standing, never from a request value (the same `callerIsAgent` the launch origin reads): only
 * the owner's stop sticks.
 */
export function causeActorOf(call: CallContext): CauseActor {
  if (call.credential?.tokenClass === 'warden') return { kind: 'warden' };
  const ferret = callerFerret(call);
  if (ferret !== undefined) return { kind: 'ferret', id: ferret };
  return callerIsAgent(call) ? { kind: 'daemon' } : { kind: 'owner' };
}
