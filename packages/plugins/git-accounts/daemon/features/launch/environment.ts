/**
 * What a ferret in a project linked to a Git account is handed so `git push` and a signed commit work as that account
 * (r9 B4): a signing-only agent socket (the environment names no other) and git's own settings, as `GIT_CONFIG_COUNT` / `GIT_CONFIG_KEY_n` /
 * `GIT_CONFIG_VALUE_n`. Plain words and paths only. The private key is not here and cannot be got from here: the socket
 * can be asked to sign an SSH signature, never to authenticate and never to hand the key over.
 * The real agent is named only to the managed helper, which runs as the same user as the ferret. GAP: a same-user ferret that works around the helper (lists the private folder, or asks `ssh/check` itself) can still authenticate with the project key and push past the guards. Closing it needs the daemon to run ssh itself and the agent to answer only that child, or ferrets out of the owner's user account.
 */
import type { GitAccount } from '../../../contract/index.ts';
import { forgeFor } from '../../forges/index.ts';
import { type GitSetting, gitParameter } from '../../lib/git-settings-text.ts';
import type { GpgKit } from '../gpg-keys/signer.ts';

/** What an account's agent and files are called, from the key service. Paths only. */
export interface AccountKit {
  readonly socket: string;
  /** A file holding the account's PUBLIC key. */
  readonly publicKeyFile: string;
  /** The pinned `known_hosts`. */
  readonly knownHosts: string;
  /** The key is registered at GitHub for pushing. */
  readonly auth: boolean;
  /** The key is registered at GitHub as a signing key. */
  readonly signing: boolean;
}

/**
 * A host nickname a project's remote is written with, spelled and numbered as written: git's `insteadOf` matches the
 * text of a URL (letter case and port too), so `GitHub-Work:o/r` and `ssh://github-work:22/o/r` each need their own.
 */
export interface SshNickname {
  readonly name: string;
  readonly port?: number;
}

const SAFE = /^[A-Za-z0-9_./@:+,=-]+$/u;
/** A path as one shell word: bare when it is plain, else single-quoted (git runs `core.sshCommand` through a shell). */
export const word = (text: string): string => (SAFE.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`);
const clean = (text: string): string => text.replace(/[\p{Cc}]/gu, ' ').trim();

/**
 * `ssh -F none` ignores the host's `~/.ssh/config` (no ProxyCommand, ForwardAgent, alias or IdentityFile of the person's);
 * `IdentitiesOnly=yes` with this one `IdentityFile` offers exactly this account's key, taken from `IdentityAgent`; the
 * host key is checked against the pinned file alone (`GlobalKnownHostsFile=none`: the machine's own
 * `ssh_known_hosts` is not consulted), never trusted on first use.
 */
export const sshCommand = (kit: AccountKit): string =>
  [
    'ssh -F none',
    '-o IdentitiesOnly=yes',
    `-o IdentityFile=${word(kit.publicKeyFile)}`,
    `-o IdentityAgent=${word(kit.socket)}`,
    '-o StrictHostKeyChecking=yes',
    `-o UserKnownHostsFile=${word(kit.knownHosts)}`,
    '-o GlobalKnownHostsFile=none',
  ].join(' ');

/** ssh offering no identity at all: no agent, no default key file, no password. */
const NO_IDENTITY_SSH =
  'ssh -F none -o IdentitiesOnly=yes -o IdentityFile=/dev/null -o IdentityAgent=none -o PasswordAuthentication=no';

/**
 * EVERY git-config(1) key that makes git sign by default (checked against git 2.55: the four keys whose text says
 * signing): commits, tags, annotated tags (`git tag -m`) and pushes. `user.signingkey`, `gpg.*`, `log.showSignature`
 * and `merge.verifySignatures` select a key or verify, and do not make git sign, so they are not here.
 */
const SIGNING_SWITCHES: readonly string[] = ['commit.gpgsign', 'tag.gpgsign', 'tag.forceSignAnnotated', 'push.gpgSign'];

/**
 * What a launch is given when the project's key for this account is expected but cannot be served: git is told to offer no
 * identity at all (no agent, no default key file, no password) instead of the machine's own, and not to sign with a key
 * that is not the project's. A push then fails where it would otherwise have succeeded as somebody else.
 *
 * Git reads `GIT_SSH_COMMAND` before `core.sshCommand` before `GIT_SSH`, and a login's environment may set either variable,
 * so the command is set in BOTH places: this part is merged after the login (core ferrets), so `GIT_SSH_COMMAND` here is
 * what git runs. Signing is switched off twice too (as settings, and as the END of `GIT_CONFIG_PARAMETERS`, which git applies
 * last, so a login's own parameters cannot keep signing on), unless the account's own GPG signer is served (`gpg`), which is a
 * separate capability that is served or refused on its own.
 */

export function noIdentityEnvironment(
  account?: GitAccount,
  gpg?: GpgKit,
  who: readonly GitSetting[] = [],
): Readonly<Record<string, string>> {
  const forge = forgeFor(account?.provider ?? 'github');
  // The identity words (and the GPG signer, when it is served) are still given: only the ssh identity and a signing key that is not
  // the project's are taken away.
  const base = account === undefined ? {} : gitEnvironment(account, undefined, gpg);
  const settings: GitSetting[] = [
    ...who,
    ['core.sshCommand', NO_IDENTITY_SSH],
    [`url.${forge.insteadOf.ssh}.insteadOf`, forge.insteadOf.https],
  ];
  const env: Record<string, string> = { ...base, GIT_SSH_COMMAND: NO_IDENTITY_SSH };
  if (gpg === undefined) {
    for (const key of SIGNING_SWITCHES) settings.push([key, 'false']);
    env['GIT_CONFIG_PARAMETERS'] = SIGNING_SWITCHES.map(key => gitParameter(key, 'false')).join(' ');
  }
  const first = Number(base['GIT_CONFIG_COUNT'] ?? '0');
  env['GIT_CONFIG_COUNT'] = String(first + settings.length);
  settings.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${String(first + index)}`] = key;
    env[`GIT_CONFIG_VALUE_${String(first + index)}`] = value;
  });
  return env;
}
/**
 * What git is told for the account. `kit` is the SSH side (an agent, for pushing or for SSH signing); `gpg` is the
 * OpenPGP signer with its public-only `GNUPGHOME`. An account signs with one of them: a GPG kit means `gpg.format`
 * `openpgp`, the signing shim named by absolute path, and the key by fingerprint. Paths and a fingerprint only.
 */
export function accountSettings(
  account: GitAccount,
  kit: AccountKit | undefined,
  gpg?: GpgKit,
  sshHelper?: string,
  aliases: readonly SshNickname[] = [],
): readonly GitSetting[] {
  const forge = forgeFor(account.provider);
  const settings: [string, string][] = [
    ['user.name', clean(account.name ?? '') || account.login],
    ['user.email', forge.noreplyEmail(account)],
  ];
  if (kit?.signing)
    settings.push(
      ['gpg.format', 'ssh'],
      ['user.signingkey', kit.publicKeyFile],
      ['commit.gpgsign', 'true'],
      ['tag.gpgsign', 'true'],
    );
  if (gpg !== undefined)
    settings.push(
      ['gpg.format', 'openpgp'],
      ['gpg.program', gpg.program],
      ['user.signingkey', gpg.fingerprint],
      ['commit.gpgsign', 'true'],
      ['tag.gpgsign', 'true'],
    );
  if (kit?.auth)
    settings.push(
      ['core.sshCommand', sshHelper === undefined ? sshCommand(kit) : word(sshHelper)],
      [`url.${forge.insteadOf.ssh}.insteadOf`, forge.insteadOf.https],
    );
  if (kit?.auth && sshHelper !== undefined) {
    settings.push(['ssh.variant', 'ssh'], ['lfs.ssh.automultiplex', 'false']);
    const rewrites = new Map<string, [string, string]>();
    for (const { name, port } of aliases) {
      const host = port === undefined ? name : `${name}:${String(port)}`;
      for (const [key, prefix] of [
        [forge.insteadOf.ssh, `git@${name}:`],
        [forge.insteadOf.ssh, `${name}:`],
        [`ssh://git@${forge.host}/`, `ssh://git@${host}/`],
        [`ssh://git@${forge.host}/`, `ssh://${host}/`],
      ] as const)
        rewrites.set(`${key}\0${prefix}`, [`url.${key}.insteadOf`, prefix]);
    }
    settings.push(...rewrites.values());
  }
  return settings;
}

/** The same as a start hands it over where the ferret has no settings file of its own (`ferret-settings.ts`), and for a copy. */
export function gitEnvironment(
  account: GitAccount,
  kit: AccountKit | undefined,
  gpg?: GpgKit,
  sshHelper?: string,
  aliases: readonly SshNickname[] = [],
  /**
   * The agent socket the FERRET is given as `SSH_AUTH_SOCK`: a signing-only one (`daemon/adapters/signing-agent.ts`), or
   * `{ socket: undefined }` for none at all. Left out, the kit's own socket is named (only a test does that).
   */
  agent?: { readonly socket: string | undefined },
): Readonly<Record<string, string>> {
  const settings = accountSettings(account, kit, gpg, sshHelper, aliases);
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(settings.length) };
  if (kit?.auth && sshHelper !== undefined) env['GIT_SSH_COMMAND'] = word(sshHelper);
  const agentSocket = agent === undefined ? kit?.socket : agent.socket;
  if (agentSocket !== undefined) env['SSH_AUTH_SOCK'] = agentSocket;
  if (gpg !== undefined) env['GNUPGHOME'] = gpg.home;
  settings.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${String(index)}`] = key;
    env[`GIT_CONFIG_VALUE_${String(index)}`] = value;
  });
  return env;
}

/**
 * No identity, for a ferret that has a settings file: ssh is the managed helper, which asks the daemon at each push and refuses in a
 * sentence; https stays turned into ssh, or the person's own stored sign-in would push. Git signs nothing by itself, and `git commit -S` meets
 * a program that refuses: it would take the person's key. `who` is the name and address the commits carry: the last account's. Left out, the
 * person's own stand. Never an empty name: Git then tells its reader to change the PERSON'S settings.
 */
export function noIdentitySettings(
  tools: { readonly sshHelper: string; readonly refuseToSign: string },
  who: readonly GitSetting[] = [],
  gpg?: GpgKit,
): readonly GitSetting[] {
  const { insteadOf } = forgeFor('github');
  return [
    ...who,
    ['core.sshCommand', word(tools.sshHelper)],
    ['ssh.variant', 'ssh'],
    [`url.${insteadOf.ssh}.insteadOf`, insteadOf.https],
    ...(gpg === undefined
      ? [
          ...SIGNING_SWITCHES.map((key): GitSetting => [key, 'false']),
          ...['gpg.program', 'gpg.ssh.program', 'gpg.x509.program'].map((key): GitSetting => [key, tools.refuseToSign]),
        ]
      : []),
  ];
}
