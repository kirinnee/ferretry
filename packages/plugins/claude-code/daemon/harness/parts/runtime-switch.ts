import type { HarnessRuntimeSwitch, RuntimeSwitchPane } from '@ferretry/core-ferrets/contract';
import { CLAUDE_RUNTIME_SWITCH, claudeRuntimeSwitchFor } from '../../lib/harness/runtime-switch.ts';
import type { ClaudeCore } from './core.ts';

/** Nothing is held per ferret; the pane (when Ferrets hands one) is only what the confirm after a typed `/model` is answered through. */
export const runtimeSwitchPart = (
  _core: ClaudeCore,
): { readonly runtimeSwitch: (pane?: RuntimeSwitchPane) => HarnessRuntimeSwitch } => ({
  /**
   * Live model, effort and fast-mode switching of a running ferret (`Harness.runtimeSwitch`). Claude Code switches by typed
   * command, so there is no picker to drive and nothing per ferret to hold: the same switch serves every pane.
   */
  runtimeSwitch(pane?: RuntimeSwitchPane): HarnessRuntimeSwitch {
    return pane === undefined ? CLAUDE_RUNTIME_SWITCH : claudeRuntimeSwitchFor(pane);
  },
});
