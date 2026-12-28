/** What the sweep remembers of Jev per flag: its last word, and why it handed a flag on. Pure: state in, state out. */
import type { WardenAnomaly } from './detect.ts';
import { rememberJevBefore } from './jev-checks.ts';
import type { WardenJevBefore } from './protocol.ts';
import { jevHandoffKey, recordJevHandoff, type WardenJevHandoff, type WardenRuntimeState } from './state.ts';

/** Remember Jev's last word on one flag (`jev-checks.ts` {@link rememberJevBefore}). */
export function withJevBefore(
  state: WardenRuntimeState,
  anomaly: { readonly sessionId: string; readonly kind: string },
  before: WardenJevBefore,
): WardenRuntimeState {
  return {
    ...state,
    jevBefore: rememberJevBefore(state.jevBefore ?? {}, jevHandoffKey(anomaly.sessionId, anomaly.kind), before),
  };
}

/** Forget Jev's last word on one flag: an investigation has taken it. */
export function forgetJevBefore(
  store: Readonly<Record<string, WardenJevBefore>>,
  sessionId: string,
  kind: WardenAnomaly['kind'],
): Readonly<Record<string, WardenJevBefore>> {
  const key = jevHandoffKey(sessionId, kind);
  return Object.fromEntries(Object.entries(store).filter(([existing]) => existing !== key));
}

export const optionalLast = (last: WardenJevBefore | undefined): { readonly last?: WardenJevBefore } =>
  last === undefined ? {} : { last };

/** Remember why Jev handed one flag on (`state.ts` {@link recordJevHandoff}): an escalation, or one it never judges. */
export function withJevHandoff(
  state: WardenRuntimeState,
  anomaly: WardenAnomaly,
  outcome: Omit<WardenJevHandoff, 'at' | 'status'>,
  nowMs: number,
): WardenRuntimeState {
  return {
    ...state,
    jevHandoffs: recordJevHandoff(state.jevHandoffs ?? {}, anomaly, {
      at: new Date(nowMs).toISOString(),
      status: anomaly.status,
      why: outcome.why,
      confidence: outcome.confidence,
      ...(outcome.recommends === undefined ? {} : { recommends: outcome.recommends }),
      ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
      ...(outcome.failure === undefined ? {} : { failure: outcome.failure }),
      ...(outcome.path === undefined || outcome.path.length === 0 ? {} : { path: outcome.path }),
      ...(outcome.node === undefined ? {} : { node: outcome.node }),
    }),
  };
}

/** Jev's one small question is held for the daemon's own lateness or memory; a port set that names no such rule follows the investigations' hold. */
export function jevHeldBy(ports: {
  readonly jevHeld?: () => boolean;
  readonly investigationsHeld?: () => boolean;
}): boolean {
  return (ports.jevHeld ?? ports.investigationsHeld)?.() === true;
}

/**
 * Jev was not asked because the daemon itself is busy: ONE log line and ONE `not_asked / busy` record per flag (the Warden page
 * shows it). Nothing is saved up: the flag is judged anew at the next look, and a flag that already has a record adds nothing.
 */
export function noteJevBusy(
  state: WardenRuntimeState,
  anomalies: readonly { readonly sessionId: string; readonly kind: string }[],
  journal: { readonly record: (type: string, data: Record<string, unknown>) => void },
): WardenRuntimeState {
  let next = state;
  for (const anomaly of anomalies) {
    if (next.jevBefore?.[jevHandoffKey(anomaly.sessionId, anomaly.kind)] !== undefined) continue;
    journal.record('fleet.warden_jev_held', { sessionId: anomaly.sessionId, kind: anomaly.kind, why: 'busy' });
    next = withJevBefore(next, anomaly, { verdict: 'not_asked', why: 'busy' });
  }
  return next;
}

/**
 * Whether the DAEMON itself is late or out of memory: the only pressure that holds Jev's one small question. The hold's
 * `reason` names the winning cause only (load beats a late loop), so the strain, which names every active cause, is read too.
 */
export function daemonBusy(
  hold: { readonly shedOptional: boolean; readonly reason: string } | undefined,
  strain: { readonly delayed?: true; readonly daemonMemoryBytes?: number } | undefined,
): boolean {
  if (hold?.shedOptional !== true) return false;
  return (
    hold.reason === 'daemon-memory' ||
    hold.reason === 'delay' ||
    strain?.delayed === true ||
    strain?.daemonMemoryBytes !== undefined
  );
}
