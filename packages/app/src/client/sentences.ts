import type { Inventory, Standing } from './inventory.ts';

/**
 * What a blocked package shows (§9.6, §5.2): ONE line in its tab, screens and panels for that daemon. The direction
 * comes from the release versions (`GET /v1/health` against the version this app was built from): app newer, the
 * daemon needs an update; daemon newer, the app needs a reload. Equal versions are ordered by the build stamp (the
 * commit time, `BUILD_TIME`): the older build is the one to update or reload; equal stamps are the same build.
 */

/** The command a person runs to update a daemon; the `fy` binary name is single-sourced and this is owner text. */
export const UPDATE_DAEMON_COMMAND = 'fy update';

/** -1, 0, 1 by semver core (`5.0.0`); a pre-release or build suffix is ignored. Unparseable sorts lowest. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string): readonly number[] => {
    const core = /^(\d+)\.(\d+)\.(\d+)/u.exec(v.trim());
    return core === null ? [-1, -1, -1] : [Number(core[1]), Number(core[2]), Number(core[3])];
  };
  const left = parts(a);
  const right = parts(b);
  for (let i = 0; i < 3; i += 1) {
    const l = left[i] ?? -1;
    const r = right[i] ?? -1;
    if (l !== r) return l < r ? -1 : 1;
  }
  return 0;
}

export type Remedy = 'update-daemon' | 'reload-app' | 'same-build';

/**
 * Said full-screen when the daemon answered the plugin list but what came back was not a plugin list, or the read failed
 * on the way (a carrier that dropped, a daemon still starting). It is NOT the "reload" sentence: reloading the app does
 * not mend a read that failed, and the app reads again by itself until it works.
 */
export const UNREADABLE_INVENTORY_SENTENCE = `Could not read what this daemon offers. Trying again — if this stays, check that the machine is running and reachable.`;

/**
 * Whether the daemon is Ferretry 4: it has NO plugin list (`404 unknown_route` on `GET /v1/plugins`) AND its health says
 * version `4.x`. Both are needed: a 404 alone could be a proxy, and a 4.x version with a failed read is just a failed read.
 */
export function isFerretryFour(inventory: Inventory | undefined, daemonVersion: string | undefined): boolean {
  return inventory?.kind === 'unreadable' && inventory.listAbsent === true && /^4\./u.test(daemonVersion?.trim() ?? '');
}

/** What this app needs of a Ferretry 4 machine, and that 5.0 does not move its data. */
export const FERRETRY_FOUR_NEEDS = `This app needs Ferretry 5.0. Ferretry 5.0 starts fresh: it does not take over your Ferretry 4 data.`;

/**
 * Said full-screen when this app meets a Ferretry 4 daemon, in the order a person needs it: what runs there, what this
 * app needs, that 5.0 starts fresh, then (`FERRETRY_FOUR_DETAIL`) what to do. It never says "trying again": it never works.
 */
export const FERRETRY_FOUR_SENTENCE = `This machine runs Ferretry 4. ${FERRETRY_FOUR_NEEDS}`;

/**
 * What to do about a Ferretry 4 daemon. The stop page's button opens the Connect page ("Your daemons" for a person who is
 * already paired), whose closed section "Ferretry isn't on that computer yet" holds the install steps; no address is named here.
 */
export const FERRETRY_FOUR_DETAIL = `To use it in this app, install Ferretry 5.0 on that machine. The button below opens the steps: look for "Ferretry isn't on that computer yet". Or keep using the Ferretry 4 app or CLI for it.`;

/**
 * Said full-screen when the daemon ANSWERED the plugin list with a refusal (`401`/`403`): this device is not accepted
 * as it is, and the daemon's own reason follows. Not "could not be read": nothing failed to be read, it was refused.
 */
export function deviceRefusedSentence(reason: string | undefined): string {
  return `This device was refused: ${reason === undefined ? 'the daemon did not say why' : reason.replace(/[.\s]+$/u, '')}.`;
}

/** One side of the comparison: its release version and the commit time it was built from (`undefined`: it says none). */
export interface BuildFacts {
  readonly version: string;
  readonly build?: number | undefined;
}

/**
 * Which side is older. A different version decides first (an explicit release bump wins across channels). On the SAME
 * version the build stamp decides: the bigger is newer, a daemon that says none predates the stamp so is older, and
 * equal non-zero stamps are one build (`same-build`: reloading or updating changes nothing). Both stamps 0 (two source
 * runs) cannot be told apart, so it stays the cheap "reload".
 */
export function remedyFor(app: BuildFacts & { readonly build: number }, daemon: BuildFacts | undefined): Remedy {
  if (daemon === undefined) return 'reload-app';
  const byVersion = compareVersions(app.version, daemon.version);
  if (byVersion !== 0) return byVersion > 0 ? 'update-daemon' : 'reload-app';
  if (daemon.build === undefined) return 'update-daemon';
  if (app.build === daemon.build) return app.build === 0 ? 'reload-app' : 'same-build';
  return app.build > daemon.build ? 'update-daemon' : 'reload-app';
}

/** The full-screen sentence for a protocol or core mismatch. */
export function wholeDaemonSentence(remedy: Remedy): string {
  switch (remedy) {
    case 'update-daemon':
      return `This daemon needs an update: run ${UPDATE_DAEMON_COMMAND} on that computer.`;
    case 'same-build':
      return 'This app and the daemon are the same build but disagree on a contract. That is a bug, and neither a reload nor an update fixes it.';
    case 'reload-app':
      return 'Reload to get the new app.';
  }
}

/**
 * Said when a session ended with the device-refused close (`4403`): the machine no longer accepts this browser, or the
 * carrier said so. Nothing is deleted — the key and the pairing stay — and pairing again is the repair (S12).
 */
export const DEVICE_NOT_ACCEPTED_SENTENCE =
  'This machine no longer accepts this browser — it was removed, or went unused for too long. Pair it again to keep using it.';

/** Where the way out is: every page of a computer with a closed part has it (`shell/behind-bar.tsx`), and this is said on pages of other computers too. */
const UPDATE_AT_THE_TOP = 'see Update at the top of its pages, once it is unlocked.';

/** The one line for a blocked package, or `undefined` when it is allowed. */
export function blockedLine(
  title: string,
  standing: Standing,
  remedy: Remedy,
  titleOf: (id: string) => string,
): string | undefined {
  if (standing.state === 'allowed') return undefined;
  switch (standing.reason) {
    case 'unread':
      return `Checking what this daemon offers…`;
    case 'missing':
      // On a daemon OLDER than this app a plugin it does not list is most likely one it predates: the update is the remedy.
      return remedy === 'update-daemon'
        ? `${title} is not on this daemon, which is older than this app: run ${UPDATE_DAEMON_COMMAND} on that computer.`
        : `${title} is not available to this device on this daemon.`;
    case 'off':
      return `${title} is off on this daemon.`;
    case 'unreadable':
      return `This daemon's plugin list could not be read, so ${title} stays paused.`;
    case 'core':
      return wholeDaemonSentence(remedy);
    case 'different': {
      const base =
        remedy === 'update-daemon'
          ? `${title} is closed until this computer is updated: ${UPDATE_AT_THE_TOP}`
          : `Reload the app to use ${title}.`;
      if (standing.via === undefined) return base;
      const via = titleOf(standing.via);
      return remedy === 'update-daemon'
        ? `${title} needs ${via}, which is closed until this computer is updated: ${UPDATE_AT_THE_TOP}`
        : `${title} needs ${via}, which needs a reload of the app.`;
    }
  }
}
