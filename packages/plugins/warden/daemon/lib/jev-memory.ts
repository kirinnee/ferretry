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
