/** An install outcome as the wire carries it: the harness by its wire key, and never the path a tool landed in (§4.1 rule 8). */
import type { ToolInstallOutcome as ToolInstallOutcomeOnWire } from '../../../contract/index.ts';
import type { SetupRefusalCode } from '../../../contract/index.ts';
import { harnessKey } from './foreign.ts';
import type { ToolInstallOutcome } from './tool-install.ts';

export function toolOutcomeOnWire(outcome: ToolInstallOutcome): ToolInstallOutcomeOnWire {
  const harness = harnessKey(outcome.harness);
  if (outcome.outcome === 'already-installed') return { harness, outcome: 'already-installed' };
  if (outcome.outcome === 'installed')
    return { harness, outcome: 'installed', command: outcome.command, output: outcome.output };
  return { ...outcome, harness };
}

/** The installer's own refusal, in the setup surface's codes. */
export const setupRefusalCodeOf = (code: string): SetupRefusalCode =>
  code === 'tool_install_unauthorized'
    ? 'fleet_setup_unauthorized'
    : code === 'tool_install_in_progress'
      ? 'fleet_setup_busy'
      : 'fleet_setup_refused';
