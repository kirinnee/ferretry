import type { HarnessProtocolFact, RunnerKey } from '@ferretry/core-ferrets/contract';
import type { HarnessConfig } from '../../contract/index.ts';
import { COPILOT_HOME_ENV } from './environment.ts';

/**
 * What Copilot declares of its own protocol (`HarnessFacts.protocol`): `copilot --acp` streams, and the pane is the normal
 * route it falls back to. `streams` is MEASURED (docs/reply-streaming.md): a fake BYOK endpoint sent a 3 445-character reply as
 * 575 small deltas over about 15 s and the client saw each one.
 */
export const COPILOT_PROTOCOL: HarnessProtocolFact = {
  kind: 'acp',
  streams: true,
  typedRoute: true,
  evidence: 'GitHub Copilot CLI 1.0.121 --acp: 575 chunks over 14.8 s, first 0.06 s (fake BYOK endpoint)',
};

/** The variables the ACP runner may be told Copilot's command sets: the private-home names every Copilot process gets. */
export const COPILOT_ACP_NAMES: readonly string[] = Object.keys(COPILOT_HOME_ENV);

/**
 * The words after `copilot` for an ACP launch. The same safety flags as the pane's (no self-update, the login token kept out of
 * shell and MCP children, no question form, `--yolo` only in skip mode) and its model and effort; no session word, because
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
    '--secret-env-vars=COPILOT_GITHUB_TOKEN',
    '--no-ask-user',
    ...(options.permissionMode === 'skip' ? ['--yolo'] : []),
    ...(options.model === undefined ? [] : ['--model', options.model]),
    ...(options.effort === undefined ? [] : ['--effort', options.effort]),
  ];
}

/** The runner a resolved channel names for a NEW ferret: `protocol` is ACP; typed (or nothing said) is the pane, so the static answer stands. */
export function routeOf(channel: 'typed' | 'protocol' | undefined): RunnerKey | undefined {
  return channel === 'protocol' ? 'acp' : undefined;
}
