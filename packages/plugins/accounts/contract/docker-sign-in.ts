import { z } from 'zod';
import type { AccountsConfig } from './wire.ts';

/**
 * DOCKER SIGN-IN, THE ONE SWITCH (W3-3a2, owner ruling 22 Dec): `dockerSignIn` in `accounts.yaml`. It is OFF unless the
 * file says `true`, and it is on only where docker sign-in can be made safe: Linux.
 *
 * - Off means off everywhere: no helper, no channel, no run folder. A missing, broken or unreadable setting is off.
 * - Turning it ON is a loosening (the owner's passkey, or the machine, confirms it); turning it OFF never is.
 */

/** What the daemon reads: `on`, `off`, or `linux-only` (this machine is not one where it can be made safe). */
export type DockerSignInState = 'on' | 'off' | 'linux-only';

/**
 * The state in effect. `fileState` is the config file's state: `invalid` is off even though the kernel keeps the last
 * good lines in effect, because a setting that cannot be read cannot be trusted to still mean yes.
 */
export function dockerSignInState(input: {
  readonly platform: string;
  readonly fileState: 'absent' | 'valid' | 'invalid' | 'held';
  readonly file: Pick<AccountsConfig, 'dockerSignIn'> | undefined;
}): DockerSignInState {
  if (input.platform !== 'linux') return 'linux-only';
  return input.fileState !== 'invalid' && input.file?.dockerSignIn === true ? 'on' : 'off';
}

/** The sentence a loosening edit is held under, or none: only off → on counts. */
export function dockerSignInDifferences(
  before: Pick<AccountsConfig, 'dockerSignIn'>,
  after: Pick<AccountsConfig, 'dockerSignIn'> | undefined,
): readonly string[] {
  return before.dockerSignIn !== true && after?.dockerSignIn === true ? [DOCKER_SIGN_IN_WORDS.allowing] : [];
}

/** The words on the screen and in the refusals: short, one idea each. */
export const DOCKER_SIGN_IN_WORDS = {
  title: 'Docker sign-in',
  /** The one plain line about the risk, where a person turns it on. */
  limit: 'Another program running as your user could catch the login while docker signs in.',
  linuxOnly: "Linux only for now. On a Mac, use docker's own login on that machine.",
  /** What a run says while the switch is off. */
  refusedOff: 'Docker sign-in is off. Turn it on in Settings › Accounts.',
  /** What a run, or a change, says on a machine that is not Linux. */
  refusedLinuxOnly: "Docker sign-in works on Linux only for now. On this machine, use docker's own login.",
  /** Beside the switch: a docker that adds settings of its own gets no login. */
  addsSettings: 'Some dockers add settings of their own (the Nix package does). Ferretry gives those no login.',
  /** Added to a run's error text when the kernel refused the helper because docker added settings of its own. */
  refusedAddsSettings:
    "Ferretry gave this docker no login: it adds settings of its own when it starts (the Nix package of docker does). Install your system's docker client package (on Ubuntu: docker.io) and put it first on Ferretry’s path, or sign in with docker's own login in a terminal on this machine.",
  /** What the owner reads where a turn-on is held for them, so the limit is in front of them whoever wrote the line (a ferret, a hand edit, the screen). */
  allowing:
    'turns docker sign-in on (another program running as your user could catch the login while docker signs in)',
  /** Beside the switch: the time a run has (`MAX_REGISTRY_RUN_MS`). */
  stopsAfter: 'A push or pull is stopped after 4 minutes.',
  /** The screen's label for the docker that would run, and what it says when none can. */
  usedLabel: 'Docker used',
  noDocker: 'No docker was found in a trusted place on this machine.',
  waiting: 'Waiting for your OK. Confirm it to turn docker sign-in on.',
} as const;

/** `GET /v1/accounts/docker-sign-in`: what the screen draws. */
export const DockerSignInViewSchema = z.strictObject({
  enabled: z.boolean(),
  /** False off Linux: the switch is shown disabled with the Linux-only sentence. */
  supported: z.boolean(),
  /** Which docker would run, by path, found without starting anything; or why none can. */
  program: z.discriminatedUnion('found', [
    z.strictObject({ found: z.literal(true), path: z.string() }),
    z.strictObject({ found: z.literal(false), why: z.string() }),
  ]),
});
export type DockerSignInView = z.infer<typeof DockerSignInViewSchema>;

/** `PUT /v1/accounts/docker-sign-in`. */
export const PutDockerSignInRequestSchema = z.strictObject({ enabled: z.boolean() });
