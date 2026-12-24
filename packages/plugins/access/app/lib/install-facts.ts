/**
 * FERRETRY'S OWN INSTALL FACTS, for the Connect page's one disclosure ("Ferretry isn't on that computer yet").
 *
 * Copied character for character out of `INSTALLATION.md`, which `scripts/validate/cli-contracts.sh` pins; a paraphrase
 * here would be a command that has never been tested. The page cannot see the reader's terminal, so these are shown and
 * copied, never checked. The tools Ferretry runs (Claude Code, Codex…) are NOT here: the setup flow that follows pairing
 * owns installing and signing in to each.
 */

/* ---------- install channels, verbatim from INSTALLATION.md ---------------- */

export type InstallChannelId = 'brew' | 'nix' | 'curl';

export interface InstallChannel {
  readonly id: InstallChannelId;
  /** What the reader recognises their own machine as. */
  readonly label: string;
  /**
   * ONE copyable block, even when it is several lines.
   *
   * Two blocks side by side read as two decisions; a route that needs three
   * commands still only needs one copy, one paste and one press of Enter.
   */
  readonly command: string;
  /**
   * The route that works when none of the named ones do.
   *
   * Flagged rather than inferred from position, because it is the FALLBACK that
   * has to be labelled as one: a `curl … | bash` line offered beside "macOS" as
   * though the two were equal choices sends Mac owners down the unsigned path
   * while `brew`, which clears the Gatekeeper quarantine for them, sits one tap
   * away. The component gives it its own full-width row for the same reason.
   */
  readonly fallback?: true;
}

/** The Homebrew cask of the 5.x line. Plain `ferretry` and `ferretry@4` give version 4 while 5.x is held. */
const BREW_CASK = 'ferretry@5';

/** The release address one version's installer is served from: never `releases/latest`, which is version 4 while 5.x is held. */
const installerUrl = (version: string): string =>
  `https://github.com/kirinnee/ferretry/releases/download/v${version}/install.sh`;

/** The one-line installer of ONE version; the installer's own default (`latest`) would install version 4. */
export const installerCommand = (version: string): string =>
  `curl -fsSL --connect-timeout 30 --max-time 600 ${installerUrl(version)} | VERSION=v${version} bash`;

/**
 * The documented install routes that give THIS version.
 *
 * Copied out of `INSTALLATION.md`, which `scripts/validate/cli-contracts.sh` pins; a paraphrase here would be a
 * command that has never been tested. apt and dnf are not offered: they give version 4 while 5.x is held. macOS is
 * arm64-only upstream. The Nix route is the flake's default package. The script needs this build's `version`; without
 * it the route is left out rather than pointing at `latest`.
 */
export const installChannels = (version: string | undefined): readonly InstallChannel[] =>
  Object.freeze([
    Object.freeze({
      id: 'brew' as const,
      label: 'macOS',
      command: [
        'brew tap kirinnee/ferretry https://github.com/kirinnee/ferretry',
        `brew install --cask ${BREW_CASK}`,
      ].join('\n'),
    }),
    Object.freeze({
      id: 'nix' as const,
      label: 'Nix',
      command: 'nix profile install github:kirinnee/ferretry',
    }),
    ...(version === undefined
      ? []
      : [
          Object.freeze({
            id: 'curl' as const,
            label: 'Anything else (script)',
            command: installerCommand(version),
            fallback: true as const,
          }),
        ]),
  ]);

/** The channel with this id, or `undefined` when this build offers none by that name (the script without a version). */
export const installChannel = (id: InstallChannelId, version: string | undefined): InstallChannel | undefined =>
  installChannels(version).find(channel => channel.id === id);

/** Proves the install landed. */
export const VERIFY_COMMAND = 'fy --version';
/** Starts the daemon and waits until it serves. */
export const DAEMON_START_COMMAND = 'fy daemon start';
/** Mints the single-use code this browser redeems. */
export const PAIR_COMMAND = 'fy pair';
/**
 * The install route to show first, guessed from the user agent.
 *
 * A guess, not a claim — every other route stays one tap away, because the
 * machine being set up is frequently NOT the one holding this page: a phone that
 * scanned the QR is pointing at a laptop. Phones therefore resolve to the route
 * most likely to work on the machine they are standing next to: an iPhone's
 * owner is probably at a Mac, an Android's owner probably at Linux. Anything
 * unrecognised gets the one-line installer, the only route that works on every
 * supported target — or Nix when this build has no version to give it.
 */
export const detectInstallChannel = (userAgent: string | undefined, version: string | undefined): InstallChannelId => {
  const agent = (userAgent ?? '').toLowerCase();
  if (agent.includes('mac') || agent.includes('iphone') || agent.includes('ipad')) return 'brew';
  return version === undefined ? 'nix' : 'curl';
};
