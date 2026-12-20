import type { HarnessProtocolFact, RunnerKey, RuntimeChannel } from '@ferretry/core-ferrets/contract';
import { resolveChannel } from '@ferretry/plugin-runtimes/contract';
import type { HarnessConfig } from '../../contract/index.ts';
import { COPILOT_HOME_ENV, COPILOT_SECRET_ENV_FLAG } from './environment.ts';

/**
 * What Copilot declares of its own protocol (`HarnessFacts.protocol`): `copilot --acp` streams, and the pane is the normal
 * route it falls back to. `streams` is MEASURED (docs/reply-streaming.md): a fake BYOK endpoint sent a 3 445-character reply as
 * 575 small deltas over about 15 s and the client saw each one.
 *
 * `defaultsTyped`: the route is OFFERED but `default` stays the pane. A GitHub sign-in over `copilot --acp` has never run live (only
 * a fake bring-your-own-provider endpoint did), so only an explicit `channel: protocol` runs it.
 */
export const COPILOT_PROTOCOL: HarnessProtocolFact = {
  kind: 'acp',
  streams: true,
  typedRoute: true,
  defaultsTyped: true,
  evidence: 'GitHub Copilot CLI 1.0.121 --acp: 575 chunks over 14.8 s, first 0.06 s (fake BYOK endpoint)',
};

/** The variables the ACP runner may be told Copilot's command sets: the private-home names every Copilot process gets. */
export const COPILOT_ACP_NAMES: readonly string[] = Object.keys(COPILOT_HOME_ENV);

/**
 * The words after `copilot` for an ACP launch. The same safety flags as the pane's (no self-update, the login token kept out of
 * shell and MCP children (a provider key too), no question form, `--yolo` only in skip mode) and its model and effort; no session word, because
 * the session is made over the protocol. The ACP runner's launch guard allows exactly these (`cli-flag-acp`).
 */
export function acpArguments(options: {
  readonly permissionMode: HarnessConfig['permissionMode'];
  readonly model?: string;
  readonly effort?: string;
}): readonly string[] {
  return [
    '--acp',
    '--no-auto-update',
    COPILOT_SECRET_ENV_FLAG,
    '--no-ask-user',
    ...(options.permissionMode === 'skip' ? ['--yolo'] : []),
    ...(options.model === undefined ? [] : ['--model', options.model]),
    ...(options.effort === undefined ? [] : ['--effort', options.effort]),
  ];
}

/**
 * The runner a NEW Copilot ferret is created on, from its runtime's `channel` through the one resolver (`resolveChannel`, the same
 * inputs the Replies control reads): `acp` for the protocol, `undefined` for the pane (Ferrets stamps `tmux`). Pure: no read, no wait.
 */
export function copilotRunnerFor(asked: RuntimeChannel | undefined, liveRepliesOn: boolean): RunnerKey | undefined {
  return resolveChannel(asked, COPILOT_PROTOCOL, liveRepliesOn, 'GitHub Copilot').channel === 'protocol'
    ? 'acp'
    : undefined;
}
