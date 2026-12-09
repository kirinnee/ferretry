import { LaunchRefusal } from '@ferretry/core-ferrets/contract';
import { AGENT_ENV, type AgentMode } from '../../contract/index.ts';

/** The two variables the launch command sets, by name: what the ACP runner is asked to accept (`AcpApi.trustEnvironment`). */
export const SETTABLE_NAMES: readonly string[] = [AGENT_ENV.mode, AGENT_ENV.home];

/**
 * Inherited variables the agent must never see: somebody else's credential or another route. The login's own variables
 * (`ANTHROPIC_*`, `OPENAI_*`, a preset's key) are NOT here: the Vault puts them in the child, and unsetting one would unsign
 * every ferret. `FY_TOKEN` is the owner's own credential; the agent runs as no owner (its slim entry refuses it as well).
 */
const UNSET = [
  'FY_TOKEN',
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'COPILOT_GITHUB_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CONFIG_DIR',
  'CLAUDECODE',
  'CODEX_HOME',
] as const satisfies readonly string[];

/** A canonical absolute path: the only spelling a launch word may take, so no flag, space-trick or `..` rides in it. */
const CANONICAL = /^\/(?:[A-Za-z0-9_. -]+\/)*[A-Za-z0-9_. -]+$/u;

function assertCanonical(path: string, what: string): string {
  if (!CANONICAL.test(path) || path.split('/').some(part => part === '.' || part === '..'))
    throw new LaunchRefusal(`The Ferretry harness needs a canonical absolute ${what}`);
  return path;
}

/**
 * `env -u … FY_AGENT_MODE=<mode> FY_AGENT_HOME=<home> <absolute fy> acp`: the runner's closed `cli-acp` shape, and the only
 * way a Ferretry harness ferret is started or resumed. The variables carry no secret: a mode word and a path.
 */
export function agentCommand(mode: AgentMode, home: string, fy: string): readonly string[] {
  assertCanonical(home, 'private home');
  assertCanonical(fy, 'fy program path');
  return [
    'env',
    ...UNSET.flatMap(name => ['-u', name]),
    `${AGENT_ENV.mode}=${mode}`,
    `${AGENT_ENV.home}=${home}`,
    fy,
    'acp',
  ];
}
