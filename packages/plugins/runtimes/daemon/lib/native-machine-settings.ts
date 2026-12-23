/**
 * A `machine.settings` save when the default runtime is a tool of its own (OpenCode, Copilot): the account model cannot
 * see such a runtime's file, so it would refuse the save. This writes `runtimes.yaml` directly, with the same rule as the
 * account side: only the keys that moved, and a key set back to its default is dropped.
 *
 * Pure.
 */
import type { AccountChange, RuntimesFile } from '../../contract/index.ts';
import { browserPortsWords } from './service/mutations.ts';

type Settings = Extract<AccountChange, { kind: 'machine.settings' }>;

/** What a `machine.settings` save to `runtimes.yaml` changes: the patch (a key set to `undefined` is removed) and the words for it. */
export interface NativeSettingsEdit {
  readonly patch: Readonly<Record<string, unknown>>;
  readonly summary: string;
}

/**
 * `standing` is the default the machine reports now (a saved one, or the fallback `claude-default` in a tool of its own): a
 * save that names it changes nothing, so it is never written back. `null` clears a saved default only when `saved` is one.
 */
export function nativeSettingsEdit(
  change: Settings,
  file: RuntimesFile | undefined,
  standing: string | undefined,
): NativeSettingsEdit {
  const patch: Record<string, unknown> = {};
  const parts: string[] = [];
  if (change.defaultRuntime === null ? file?.defaultRuntime !== undefined : change.defaultRuntime !== standing) {
    patch.defaultRuntime = change.defaultRuntime ?? undefined;
    parts.push(
      change.defaultRuntime === null
        ? 'the default runtime for new agents back to automatic'
        : `the default runtime for new agents to ${change.defaultRuntime}`,
    );
  }
  if (
    change.browserPorts !== undefined &&
    JSON.stringify(change.browserPorts) !== JSON.stringify(file?.browserPorts ?? 'random')
  ) {
    patch.browserPorts = change.browserPorts === 'random' ? undefined : change.browserPorts;
    parts.push(`the browser ports to ${browserPortsWords(change.browserPorts)}`);
  }
  if (
    change.browserFirewallFailure !== undefined &&
    change.browserFirewallFailure !== (file?.browserFirewallFailure ?? 'warn')
  ) {
    patch.browserFirewallFailure = change.browserFirewallFailure === 'warn' ? undefined : change.browserFirewallFailure;
    parts.push(`the loopback firewall failure policy to ${change.browserFirewallFailure}`);
  }
  if (change.autoResume !== (file?.autoResume ?? true)) {
    patch.autoResume = change.autoResume;
    parts.push(`auto-resume after restart ${change.autoResume ? 'on' : 'off'}`);
  }
  return { patch, summary: parts.length === 0 ? 'Keep machine settings the same' : `Set ${parts.join('; ')}` };
}
