import { BUS_ERROR_SENTENCES } from './errors.ts';
import type { ProcessGrants } from './grants.ts';
import type { HostMethodName } from './host-methods.ts';
import type { BuildHash, BusProtocol, ProcessIdentity } from './identity.ts';
import type { BusLimits, CrashBudgetState } from './limits.ts';

/**
 * The handshake. The process speaks first: its `hello` repeats the identity the host launched it with, the protocol
 * number and the hash of the program it runs. The host answers `welcome` (grants, limits, budget) or `refused` and
 * closes. Nothing else crosses before `welcome`; a frame that does is a `malformed` close.
 *
 * ONE VERSION: the protocol must be {@link BusProtocol} and the build must be the hash the host launched (its own
 * build for a kernel process, the approved bundle's for a code plugin). Any difference is refused with a sentence —
 * there is no older reader and no negotiation.
 */
export interface HelloFrame {
  readonly t: 'hello';
  readonly protocol: BusProtocol;
  readonly build: BuildHash;
  readonly identity: ProcessIdentity;
}

export interface WelcomeFrame {
  readonly t: 'welcome';
  readonly protocol: BusProtocol;
  readonly grants: ProcessGrants;
  /**
   * The host methods THIS process may call (`./host-methods.ts`), from its owner's manifest and never more. A call to
   * any other is answered `not-granted` as a value at call time, never a throw. There is no default of "all".
   */
  readonly hostMethods: readonly HostMethodName[];
  /** The limits for this process's kind: the beat pair may be looser for a kind that needs it (`./limits.ts`). */
  readonly limits: BusLimits;
  readonly budget: CrashBudgetState;
}

/** Why a hello was refused, and the one sentence each carries. */
export const HELLO_REFUSALS = {
  'protocol-mismatch': 'This process speaks another bus protocol than the daemon; they come from different builds.',
  'build-mismatch': 'This process is not the program the daemon started or approved.',
  'unknown-process': 'The daemon did not start a process with this identity.',
  /** A linked Tail host whose build is not this daemon's: it is told to update that machine, never negotiated with. */
  'host-build-mismatch':
    'This Tail host runs another build than the daemon. Update that machine so it runs the same build as the daemon.',
  /** A link whose host key the daemon holds no live record for, or whose hello names another host than the key proved. */
  'unknown-host': 'The daemon holds no paired host with this identity. Pair the host again from this daemon.',
  /** A hello from an epoch older than the one the host holds: an orphan of an earlier start. */
  'stale-epoch': 'This process is from an earlier start and is no longer wanted.',
  parked: BUS_ERROR_SENTENCES.parked,
} as const;

export type HelloRefusalCode = keyof typeof HELLO_REFUSALS;

export interface RefusedFrame {
  readonly t: 'refused';
  readonly code: HelloRefusalCode;
  readonly sentence: string;
}
