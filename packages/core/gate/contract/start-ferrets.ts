import { CAPABILITIES } from './policy.ts';
import type { CallerGovernance } from './standing.ts';

/**
 * Whether the caller's DEVICE may start ferrets: it holds `fleet.configure` (the capability that starts one, as `POST /v1/rounds/:task/start`
 * asks). The ONE owner of this rule: the Board reads it for its own writes and Asks stores it beside an answer, so a paired device that holds
 * only `fleet.use` (`fy pair --limited`) is told apart the same way in both.
 *
 * - `true`: governance was read and it is not governed (the host), or it is governed and the grant holds `fleet.configure` right now.
 * - `false`: governance was read, the caller is governed, and it lacks `fleet.configure`.
 * - `undefined`: governance is missing or unreadable. Nothing is guessed: a reader that needs a yes or a no decides what "not known" means.
 */
export const deviceMayStartFerrets = (governance: CallerGovernance | undefined): boolean | undefined => {
  if (governance === undefined) return undefined;
  if (governance.governed !== true) return true;
  return governance.decide({ capability: CAPABILITIES.fleet, axis: 'configure' }).allowed;
};
