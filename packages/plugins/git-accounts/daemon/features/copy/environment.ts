/**
 * The git environment of ONE copy: the project's launch environment for the picked account (`../launch/environment.ts`, never a second
 * one) with ssh as its only way out. The person's own gitconfig, hooks, filters-by-config, askpass, agent and ssh identity cannot
 * take part: system and global config are switched off, so an `insteadOf` to https of theirs cannot lead the copy past the key.
 */
import type { GitAccount } from '../../../contract/index.ts';
import { type AccountKit, gitEnvironment, sshCommand } from '../launch/environment.ts';

/** Git config the copy adds after the launch environment's own, so nothing before it can switch these back. */
const COPY_SETTINGS: readonly (readonly [string, string])[] = [
  ['core.hooksPath', '/dev/null'],
  ['core.fsmonitor', 'false'],
  ['protocol.allow', 'never'],
  ['protocol.ssh.allow', 'always'],
  ['advice.detachedHead', 'false'],
];

/** Names a login or the person's own shell may have set that would give git another way out: never passed on. */
const DROPPED: ReadonlySet<string> = new Set([
  'GIT_SSH',
  'GIT_PROXY_COMMAND',
  'GIT_EXEC_PATH',
  'GIT_DIR',
  'GIT_WORK_TREE',
  // Git reads these after the numbered settings, so they would stand over the copy's own.
  'GIT_CONFIG_PARAMETERS',
]);

export function copyEnvironment(
  account: GitAccount,
  kit: AccountKit,
  inherited: Readonly<Record<string, string>> = {},
): Readonly<Record<string, string>> {
  const base = gitEnvironment(account, kit);
  const first = Number(base.GIT_CONFIG_COUNT ?? '0');
  const settings: Record<string, string> = {};
  COPY_SETTINGS.forEach(([key, value], index) => {
    settings[`GIT_CONFIG_KEY_${String(first + index)}`] = key;
    settings[`GIT_CONFIG_VALUE_${String(first + index)}`] = value;
  });
  const env: Record<string, string> = {
    ...inherited,
    ...base,
    ...settings,
    GIT_CONFIG_COUNT: String(first + COPY_SETTINGS.length),
    // ssh is the only protocol, and only the project's key is offered: BatchMode so nothing can ask a question nobody sees.
    GIT_SSH_COMMAND: `${sshCommand(kit)} -o BatchMode=yes -o ConnectTimeout=20`,
    SSH_AUTH_SOCK: kit.socket,
    GIT_ALLOW_PROTOCOL: 'ssh',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '/bin/false',
    SSH_ASKPASS: '/bin/false',
    GIT_OPTIONAL_LOCKS: '0',
    // git's own words are read for a percent and for what went wrong: always in English.
    LC_ALL: 'C',
  };
  return Object.fromEntries(Object.entries(env).filter(([name]) => !DROPPED.has(name)));
}
