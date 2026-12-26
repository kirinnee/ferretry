/**
 * The narrow slice of the per-daemon client (`PluginClient`, §9.6) the runtimes app uses. Everything here reaches a
 * daemon through `call(routeKey, init)`; no code in this half holds a base URL, a token or a fetch. The shell hands
 * the real client to `implementApp`'s `build`, and a test hands a scripted one.
 */

import type { PluginClient } from '@ferretry/kernel/manifest';

export type RuntimesClient = Pick<PluginClient, 'call'>;

/** The failure fields a shell client puts on what it throws (`DaemonCallError`): read structurally, never by class. */
export interface CallFailure {
  readonly status?: unknown;
  readonly code?: unknown;
  readonly message?: unknown;
  /** The refusal's whole JSON body, when the carrier kept it (a refusal that carries facts beside its sentence). */
  readonly body?: unknown;
  /** `true` when the call died on the way instead of with an answer from the daemon. */
  readonly carrier?: unknown;
}

export const callFailure = (failure: unknown): CallFailure | null =>
  typeof failure === 'object' && failure !== null ? (failure as CallFailure) : null;

/**
 * The client a screen that re-reads on a change talks through: `call`, and `subscribe` and `feed` when the shell
 * hands them. A screen under test is handed `call` alone and simply hears no events.
 */
export type LiveRuntimesClient = RuntimesClient & Partial<Pick<PluginClient, 'subscribe' | 'feed'>>;
