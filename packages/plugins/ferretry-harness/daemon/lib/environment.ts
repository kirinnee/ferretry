import { LaunchRefusal } from '@ferretry/core-ferrets/contract';
import { AGENT_ENV, type AgentMode } from '../../contract/index.ts';

/** The variables the launch command sets, by name: what the ACP runner is asked to accept (`AcpApi.trustEnvironment`). */
export const SETTABLE_NAMES: readonly string[] = [
  AGENT_ENV.mode,
  AGENT_ENV.home,
  AGENT_ENV.readable,
  AGENT_ENV.stateHome,
];

/**
 * Inherited variables the agent must never see: somebody else's credential or another route. The login's own variables
 * (`ANTHROPIC_*`, `OPENAI_*`, a preset's key) are NOT here: the Vault puts them in the child, and unsetting one would unsign
 * every ferret. `FY_TOKEN` is the owner's own credential; the agent runs as no owner (its slim entry refuses it as well).
 * A development shell's variables reach a launch unjudged, so the ones that would move the ferret are here too: another daemon's
 * address, the other names of a ferret's credential (a launch mints only `FY_SESSION_TOKEN`), and the file every bash reads first.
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
  'FY_URL',
  'FY_SESSION_BOARD_CAPABILITY',
  'DSH_FERRETRY_SESSION',
  'BASH_ENV',
] as const satisfies readonly string[];

/** A canonical absolute path: the only spelling a launch word may take, so no flag, space-trick or `..` rides in it. */
const CANONICAL = /^\/(?:[A-Za-z0-9_. -]+\/)*[A-Za-z0-9_. -]+$/u;

function assertCanonical(path: string, what: string): string {
  if (!CANONICAL.test(path) || path.split('/').some(part => part === '.' || part === '..'))
    throw new LaunchRefusal(`The Ferretry harness needs a canonical absolute ${what}`);
  return path;
}

/**
 * `env -u … FY_HOME=<state home> FY_AGENT_MODE=<mode> FY_AGENT_HOME=<home> FY_AGENT_READABLE=<folders> <absolute fy> acp`: the runner's
 * closed `cli-acp` shape, and the only way a Ferretry harness ferret is started or resumed. The variables carry no secret: a mode word
 * and paths. They are set here, after everything a login or a plugin put in the environment, so neither can move the ferret's home.
 */
export function agentCommand(
  mode: AgentMode,
  home: string,
  fy: string,
  readable: readonly string[],
  stateHome: string,
): readonly string[] {
  assertCanonical(home, 'private home');
  assertCanonical(stateHome, 'state home');
  assertCanonical(fy, 'fy program path');
  for (const folder of readable) assertCanonical(folder, 'hand-off folder');
  return [
    'env',
    ...UNSET.flatMap(name => ['-u', name]),
    `${AGENT_ENV.stateHome}=${stateHome}`,
    `${AGENT_ENV.mode}=${mode}`,
    `${AGENT_ENV.home}=${home}`,
    ...(readable.length === 0 ? [] : [`${AGENT_ENV.readable}=${readable.join(':')}`]),
    fy,
    'acp',
  ];
}
