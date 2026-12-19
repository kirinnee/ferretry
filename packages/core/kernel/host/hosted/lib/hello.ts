import {
  BUS_LIMITS,
  BUS_PROTOCOL,
  type BuildHash,
  type BusLimits,
  type CrashBudgetState,
  type HelloFrame,
  type HostMethodName,
  type ProcessGrants,
  type ProcessIdentity,
} from '../../../contract/bus/index.ts';
import type { Admission } from '../../../bus/index.ts';
import type { HostedKind } from './kinds.ts';

/** What the host launched, and so what a hello must say. */
export interface Launched {
  readonly identity: ProcessIdentity;
  /** The hash of the program the host started: this build of `fyd` for one the kernel runs itself. */
  readonly build: BuildHash;
}

export interface HelloContext {
  readonly launched: Launched;
  readonly kind: HostedKind;
  readonly grants: ProcessGrants;
  readonly hostMethods: readonly HostMethodName[];
  /** Where the process stands against its crash budget. */
  readonly budget: CrashBudgetState;
  readonly parked: boolean;
}

/**
 * The host's decision on a hello, as `Admission`: a welcome with the kind's limits, or the first refusal that applies.
 * The order is fixed so the sentence names the most basic mismatch: parked, protocol, identity, epoch, build. An epoch
 * newer than the one launched is not a start this host made, so it is `unknown-process`, never trusted.
 */
export function admitHello(hello: HelloFrame, context: HelloContext): Admission {
  const { launched } = context;
  if (context.parked) return { ok: false, code: 'parked' };
  if (hello.protocol !== BUS_PROTOCOL) return { ok: false, code: 'protocol-mismatch' };
  const expected = launched.identity;
  const who = hello.identity;
  if (who.kind !== expected.kind || who.owner !== expected.owner || who.instance !== expected.instance)
    return { ok: false, code: 'unknown-process' };
  if (who.epoch < expected.epoch) return { ok: false, code: 'stale-epoch' };
  if (who.epoch > expected.epoch) return { ok: false, code: 'unknown-process' };
  if (hello.build !== launched.build) return { ok: false, code: 'build-mismatch' };
  const limits: BusLimits = { ...BUS_LIMITS, ...context.kind.heartbeat };
  return {
    ok: true,
    welcome: {
      t: 'welcome',
      protocol: BUS_PROTOCOL,
      grants: context.grants,
      hostMethods: context.hostMethods,
      limits,
      budget: context.budget,
    },
  };
}
