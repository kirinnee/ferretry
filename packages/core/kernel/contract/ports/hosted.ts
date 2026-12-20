import type { BusPeer, ProcessState, SendableApi } from '../bus/index.ts';
import type { Cancel } from './clock.ts';

/**
 * THE HOSTED PROCESSES THE KERNEL RUNS, as the plugin that owns one sees them: READ ONLY. The kernel starts, supervises and
 * stops them (a plugin cannot start a program, name an environment or end a process through this); a plugin only reaches the
 * process it owns, to talk to it over the bus and to hear when it comes up or goes away. A kind another plugin owns, or one
 * nobody runs, answers `undefined` / a listener that is never called.
 */
export interface HostedPort {
  /**
   * A peer on the bus to the owner's process of this kind. It always answers: a process that is not up answers every call
   * with the bus's closed or parked refusal as a value (never a throw), so a caller keeps one peer and watches `onState`.
   */
  peer<Remote extends SendableApi<Remote>>(kind: string): BusPeer<Remote> | undefined;
  /** Told the process's state now and at every change after, until cancelled. */
  onState(kind: string, listener: (state: ProcessState) => void): Cancel;
}

/** The port of a plugin that owns no hosted process: it reaches nothing and hears nothing. */
export const NO_HOSTED_PORT: HostedPort = { peer: () => undefined, onState: () => () => undefined };
