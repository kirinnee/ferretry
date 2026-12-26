import { nixUpdateWithCopy, PREVIEW_INSTALLER } from '@ferretry/std';
import { daemonTitle } from '../daemons/daemon-list.ts';
import {
  compareVersions,
  FERRETRY_FOUR_DETAIL,
  FERRETRY_FOUR_NEEDS,
  UPDATE_DAEMON_COMMAND,
} from '../client/sentences.ts';
import type { ShellRuntime } from './runtime.ts';

/**
 * EVERY "THIS BROWSER CANNOT USE THIS MACHINE AT ALL" END STATE, as ONE full-page screen instead of a line over an empty
 * shell. The shell asks {@link stopOf} about the machine a route is on; when it answers, the frame leaves its chrome and draws
 * {@link describeStop}'s words on one page (`machine-stop-page.tsx`). Pure: the words live here so they can be proved without
 * a browser, and no state of the machine is read except through the runtime's own answers.
 *
 * Nothing here is a verdict about a plugin: a single plugin that is off, missing or of another build keeps its own line in its
 * own screen (`blockedLine`); this is only for the states where NO screen of the machine can work.
 */

export type StopKind =
  /** The machine closed a session with `4403`: this browser was removed, or went unused for too long. */
  | 'refused'
  /** The address answered, but the daemon there is not the one this browser paired (it was reinstalled or replaced). */
  | 'replaced'
  /** The machine answered the plugin list with a `401`/`403`: it knows this browser and will not serve it. */
  | 'turned-away'
  /** The browser holds a pairing but cannot open any session (no key kept for it, or no carrier). */
  | 'no-key'
  /** The plugin list could not be read, or was not a plugin list. */
  | 'unreadable'
  /** The machine runs Ferretry 4: no plugin list, and its health says 4.x. This app needs 5.0. */
  | 'ferretry-4'
  /** The app is newer than the machine (protocol or a core piece differs): the machine needs `fy update`. */
  | 'needs-update'
  /** The machine is newer than the app (or the same version, a different build): reloading gets the new app. */
  | 'needs-reload'
  /** The address names a machine this browser holds no pairing for. */
  | 'not-paired'
  /** Nothing has answered for the grace and nothing was drawn before: the page stops waiting and says so. */
  | 'silent';

/** What the page's one main button does. */
type StopAction = 'pair-again' | 'reload' | 'look' | 'pair-new' | 'retry';

export interface StopFacts {
  readonly kind: StopKind;
  /** The machine's name as this browser knows it; `undefined` for a machine it holds no pairing for. */
  readonly machine: string | undefined;
  /** The machine's own sentence, for `turned-away` (never a body). */
  readonly reason?: string;
  /** Which core piece or why the read failed, for the reference line (names and ids only). */
  readonly detail?: string;
  /** For `unreadable`: the relay refused this page for one of its counts. */
  readonly relayRefused?: true;
  /** Beside it: it had no place left for this page. */
  readonly placesTaken?: true;
  /** The status the machine answered, for `turned-away`. */
  readonly status?: number;
  /** Since when the machine has not answered (epoch ms), when it is known: said on the page as its own line. */
  readonly since?: number;
  /**
   * For `needs-reload` (and the command of `needs-update`): the version BOTH sides report when they are equal. Then the direction is unknowable (every 5.0
   * preview build is `5.0.0`), so the page must not claim the machine is newer: an older machine would loop on Reload.
   * It is set only when neither side has a build stamp to compare (two source runs).
   */
  readonly sameVersion?: string;
  /** For `needs-reload`: both sides are ONE build (equal stamps) yet disagree on a contract: a bug, not fixed by reload or update. */
  readonly sameBuild?: true;
  /** For `needs-reload`: a reload was seen to bring the app this page runs again (`newer-app.ts`). */
  readonly newerApp?: 'not-yet' | 'still-not-yet';
  /** For `unreadable`: the machine answered, with a list that names nothing. The repair is on the machine, not on the way to it. */
  readonly empty?: true;
}

/** One way to update: a question the reader answers by knowing how they installed, what it does, and the one line. */
export interface StopWay {
  readonly id: 'installer' | 'nix' | 'here';
  /** When this way is the right one, e.g. "You installed with Nix". */
  readonly heading: string;
  /** What the line does, in plain words (and nothing the line does not do). */
  readonly note: string;
  /** Small words UNDER the line (what to do once it has run), when there are any. */
  readonly after?: string;
  /** The line; `undefined` only when it cannot be written (the note then gives the steps in words). */
  readonly command?: string;
}

export interface MachineStop {
  readonly kind: StopKind;
  /** Plain words, no error code. */
  readonly headline: string;
  /** One or two sentences of why, and what repairs it. */
  readonly why: string;
  /** A second short paragraph, when the page has two things to say: what is going on in `why`, what to do here. */
  readonly next?: string;
  /** The command a person runs on the machine, when the repair is one. */
  readonly command?: string;
  /** In front of `ways`: how a person sees which way their copy was installed (one short line). */
  readonly check?: string;
  /** The ways to update, one per kind of install, each with its OWN line and copy button. */
  readonly ways?: readonly StopWay[];
  readonly primary: { readonly action: StopAction; readonly label: string };
  /** A small line for a person helping: the code or the piece, never in the headline. */
  readonly reference: string;
}

/**
 * The repair for a machine on the same version number but an older build. `fy update` cannot do it: with equal versions
 * it answers "already up to date" (`updater.ts` `#refreshDefinition`). A real machine installs as the nix profile entry `v5`
 * (`nix profile install …#v5`), which a refreshed upgrade moves to the newest build; then the daemon restarts. The name is `v5`,
 * not `preview`: `#preview` is only the TEST build, and `upgrade preview` on a machine with no such entry finds nothing, restarts the
 * old daemon and brings this page back (a dead end). The hint below says what to do when the entry has another name.
 *
 * THE LINE IS ALWAYS THE ONE WITH A COPY: `nixUpdateWithCopy` (`@ferretry/std`, `install-lines.ts`, the one spelling) is a short call of
 * the update script at one fixed commit; the script stops the daemon, copies the Ferretry folder and only then upgrades, so a newer
 * build that changes stored files can be undone. No page shows a bare `nix profile upgrade` for this entry, and a test holds that
 * over the sources.
 */
const REAL_ENTRY = 'v5';

/** In front of the line: what it does first, in one plain sentence. */
const COPY_FIRST = 'This keeps a copy of your data first.';

/**
 * The Nix way of the update page: the question, what it does first, and the one line (which the page gives its own copy
 * button that copies ALL of it). `nixUpdateWithCopy` throws on a name it cannot put into a pasted line; the way then holds the steps in words with no
 * ready line, never a broken page. "Keeps a copy of your data first" is said here and nowhere else: only THIS line does it.
 */
export function nixWay(name: string, entry: string): StopWay {
  try {
    return {
      id: 'nix',
      heading: 'You installed with Nix',
      note: `${COPY_FIRST} ${runOn(name)}`,
      command: nixUpdateWithCopy(entry),
    };
  } catch {
    return nixSteps(name);
  }
}

/** The Nix way in words, where no ready line fits. */
function nixSteps(name: string): StopWay {
  return {
    id: 'nix',
    heading: 'You installed with Nix',
    note: `Run these on ${name}, one after the other: stop the daemon with fy daemon stop, copy the folder ~/.ferretry to a new name next to it, update the Ferretry entry in nix profile list with nix profile upgrade --refresh and its name, then start the daemon again with fy daemon restart.`,
  };
}

/**
 * The installer way: the preview installer of `@ferretry/std` (`install-lines.ts`, the one spelling; never written a second time here). The installer
 * restarts the daemon and makes NO copy of the data first, and the note says so beside the line. It needs `curl`, which the installer itself puts on a
 * computer that lacks it, so every computer it installed has it.
 */
function installerWay(name: string): StopWay {
  return {
    id: 'installer',
    heading: 'You installed with the install line (curl or wget)',
    // "Not for a Nix install" first (an installer line on a Nix copy moves the service to ~/.local/bin and leaves Nix behind); the copy comes before anything the line does: once the line has run it is too late for it. Three small sentences in all (the last is under the line).
    note: `Not for a Nix install: it would put a second Ferretry beside it, and the Nix line would stop working. This makes no copy of your data. To keep one, first run fy daemon stop and copy the folder ~/.ferretry. The line restarts the daemon; running ferrets go on. The pairing link at the end is not needed: press Ctrl+C. ${runOn(name)}`,
    after: 'If this page is still here afterwards, wait two minutes and run the line again.',
    command: PREVIEW_INSTALLER,
  };
}

/**
 * One short line: how to see which way a copy was installed. The two paths are the ones the installer and Nix really use
 * (`scripts/release/install.sh` `BIN_DIR` defaults to `~/.local/bin`; a Nix profile puts `fy` under `~/.nix-profile`).
 */
const CHECK_LINE =
  'Not sure? Run command -v fy there. A path with nix in it means Nix, one with .local/bin means the install line.';

/** What the update page shows when the version numbers are equal (so `fy update` would say "up to date"): the check line and both ways. */
const bothWays = (name: string): { readonly check: string; readonly ways: readonly StopWay[] } => ({
  check: CHECK_LINE,
  ways: [nixWay(name, REAL_ENTRY), installerWay(name)],
});

/**
 * Small, in front of the reference line, and only beside the nix command: the entry's name can differ; the line copies `~/.ferretry` unless
 * `FY_HOME` is set in THAT terminal (a service can have it while the terminal has not), so a person with data elsewhere exports it first (a plain assignment is not passed on to `fy`); and
 * a machine that was not set up with Nix has no such entry, so it copies the folder and updates the way it was installed.
 */
const ENTRY_NAME_HINT =
  'Is the Nix entry called something else in nix profile list? Use that name in place of v5. Your data is in another folder? Run export FY_HOME=<that folder> in that terminal first. Installed another way? Stop the daemon (fy daemon stop), copy the folder ~/.ferretry, update it the way you installed it, then run fy daemon restart.';

/**
 * The line that introduces the command: it names the machine, because the command must run THERE, not on this device. The words make
 * no promise that the page opens by itself afterwards: by reading, a new connection reads the machine's version again
 * (`daemon-client.ts` `onReconnect` → `#reread`) and `stopOf` finds no stop, but a reader showed that an idle page may stay, and how
 * long it takes is not measured. So the page says: press Reload if it is still here.
 */
const runOn = (name: string): string => `Run this in a terminal on ${name}:`;

const the = (machine: string | undefined): string => machine ?? 'that machine';

/** `a, b and c`. */
const listed = (names: readonly string[]): string =>
  names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

/**
 * The reference line for a build mismatch, in plain words when every cause is a piece "with a different contract"
 * (`asks, vault and mailbox were built differently on each side`); any other cause keeps its own words.
 */
function buildReference(detail: string | undefined): string {
  if (detail === undefined) return 'Reference: versions differ.';
  const parts = detail.split('; ').map(cause => /^(\S+) has a different contract$/u.exec(cause)?.[1]);
  const names = parts.filter((name): name is string => name !== undefined);
  return names.length === parts.length && names.length > 0
    ? `Reference: ${listed(names)} ${names.length === 1 ? 'was' : 'were'} built differently in this app and on that machine.`
    : `Reference: ${detail}.`;
}

/** The page's words for one end state. Total: every kind has them. */
export function describeStop(facts: StopFacts): MachineStop {
  const name = the(facts.machine);
  switch (facts.kind) {
    case 'refused':
      return {
        kind: 'refused',
        headline: `This browser isn't connected to ${name} any more`,
        why: `This browser was removed from ${name}, or it went unused for too long. Pair it again to keep using ${name}.`,
        primary: { action: 'pair-again', label: 'Pair again' },
        reference: 'Reference: the machine ended the session as not accepted (4403).',
      };
    case 'replaced':
      return {
        kind: 'replaced',
        headline: `${name} was reinstalled or replaced`,
        why: `Something is answering at the address this browser paired with, but it is not the same ${name} any more. Pair this browser with it again.`,
        primary: { action: 'pair-again', label: 'Pair again' },
        reference: 'Reference: the address answered, but not as the machine this browser paired with (4404).',
      };
    case 'turned-away': {
      const said =
        facts.reason === undefined || facts.reason === ''
          ? 'It did not say why.'
          : `It said: ${facts.reason.replace(/[.\s]+$/u, '')}.`;
      return {
        kind: 'turned-away',
        headline: `This browser was turned away by ${name}`,
        why: `${said} Pairing this browser again usually fixes it.`,
        primary: { action: 'pair-again', label: 'Pair again' },
        reference: `Reference: the machine answered ${facts.status ?? 403} to the plugin list.`,
      };
    }
    case 'no-key':
      return {
        kind: 'no-key',
        headline: `This browser can't reach ${name}`,
        why: `This browser has no working way in to ${name}: its saved key may be gone (site data cleared) or unreadable, or no route to it is available. Pairing it again usually fixes it.`,
        primary: { action: 'pair-again', label: 'Pair again' },
        reference: 'Reference: no session could be opened for this pairing.',
      };
    case 'unreadable':
      // The relay answered that every place is taken: the machine runs, and "check that it is reachable" would be untrue.
      if (facts.placesTaken === true)
        return {
          kind: 'unreadable',
          headline: `Too many pages of ${name} are open`,
          why: 'Close Ferretry in another tab or on another device. This page then goes on by itself.',
          primary: { action: 'reload', label: 'Reload' },
          reference: `Reference: ${facts.detail ?? 'the relay has no place left'}.`,
        };
      if (facts.relayRefused === true)
        return {
          kind: 'unreadable',
          headline: `Can't read what ${name} offers right now`,
          why: 'Too many connections were opened within a minute. The app keeps trying on its own, and this passes within a minute.',
          primary: { action: 'reload', label: 'Reload' },
          reference: `Reference: ${facts.detail ?? 'the relay refused this page'}.`,
        };
      if (facts.empty === true)
        return {
          kind: 'unreadable',
          headline: `Can't read what ${name} offers right now`,
          why: `${name} answered, but it can't say what this browser may use. Some of its settings may wait for your yes.`,
          next: `Run this in a terminal on ${name}. It says what waits for you:`,
          command: 'fy config status',
          primary: { action: 'reload', label: 'Reload' },
          reference: `Reference: ${facts.detail ?? 'this machine sent an empty plugin list'}.`,
        };
      return {
        kind: 'unreadable',
        headline: `Can't read what ${name} offers right now`,
        why: `The app keeps trying on its own. Check that ${name} is running and reachable, or reload.`,
        primary: { action: 'reload', label: 'Reload' },
        reference: `Reference: ${facts.detail ?? 'the plugin list could not be read'}.`,
      };
    case 'ferretry-4':
      return {
        kind: 'ferretry-4',
        headline: `${name} runs Ferretry 4`,
        why: FERRETRY_FOUR_NEEDS,
        next: FERRETRY_FOUR_DETAIL,
        primary: { action: 'pair-new', label: 'See how to install 5.0' },
        reference: 'Reference: no plugin list (404 unknown_route) and a 4.x version.',
      };
    case 'needs-update':
      return {
        kind: 'needs-update',
        headline: `Update ${name} to keep using it`,
        why: `This app is newer than ${name}. Update it, then press Reload if this page is still here.`,
        // On one version number `fy update` says "already up to date": the build stamp is what showed it is older.
        // Bare `fy update` (versions differ) makes no copy: it stays until the updater with the copy inside has landed, before 5.0.1.
        ...(facts.sameVersion === undefined ? { next: runOn(name), command: UPDATE_DAEMON_COMMAND } : bothWays(name)),
        primary: { action: 'reload', label: 'Reload' },
        reference:
          facts.sameVersion === undefined
            ? buildReference(facts.detail)
            : `${ENTRY_NAME_HINT} ${buildReference(facts.detail)}`,
      };
    case 'needs-reload':
      if (facts.sameBuild === true)
        return {
          kind: 'needs-reload',
          headline: `This app and ${name} are the same build, but disagree`,
          why: `Both were built from the same commit, yet they do not agree on a contract. Reloading or updating will not change that: it is a bug to report, not something to repair here.`,
          primary: { action: 'reload', label: 'Reload' },
          reference: buildReference(facts.detail),
        };
      if (facts.sameVersion !== undefined)
        return {
          kind: 'needs-reload',
          headline: `This app and ${name} are different builds`,
          why: `Both say version ${facts.sameVersion}, so the app cannot tell which is older. Reload once. If this page comes back, update ${name}.`,
          ...bothWays(name),
          primary: { action: 'reload', label: 'Reload' },
          reference: `${ENTRY_NAME_HINT} ${buildReference(facts.detail)}`,
        };
      if (facts.newerApp !== undefined)
        return {
          kind: 'needs-reload',
          headline: 'The new app is not here yet',
          why: `${name} is newer than this app, and a reload would bring this same app again for now.`,
          next: `${facts.newerApp === 'still-not-yet' ? 'Looked just now: still not here. ' : ''}This page keeps looking and opens the new app when it is there. If that takes longer than half an hour, ${name} may run a build that has no app on this site.`,
          primary: { action: 'look', label: 'Look now' },
          reference: buildReference(facts.detail),
        };
      return {
        kind: 'needs-reload',
        headline: `This app needs a reload to use ${name}`,
        why: 'That machine is newer than this app. A reload gets the new app as soon as this site has it.',
        primary: { action: 'reload', label: 'Reload' },
        reference: buildReference(facts.detail),
      };
    case 'silent':
      return {
        kind: 'silent',
        headline: `${name} isn't answering`,
        why: `The app stopped waiting for it. It may be switched off, asleep or out of reach. You can try again, use another computer, or remove this one from this device.`,
        primary: { action: 'retry', label: 'Try again' },
        reference: 'Reference: no answer within the wait.',
      };
    case 'not-paired':
      return {
        kind: 'not-paired',
        headline: `This browser isn't paired with ${name}`,
        why: 'The pairing was forgotten here, or this link is old. Pair this browser with a machine to continue.',
        primary: { action: 'pair-new', label: 'Pair a machine' },
        reference: 'Reference: no pairing for this address.',
      };
  }
}

/** Whether this page is about a machine that is, or may be, behind: only there its update door is asked. */
export const mayBeBehind = (facts: StopFacts): boolean =>
  facts.kind === 'needs-update' && facts.sameVersion !== undefined;

/**
 * The ways to show once the machine's update door has said how it was installed: the one that fits, instead of a question. A machine that
 * can be updated by a press (and so has `fy update`) shows that command under the button. Without a door, or one that names no way the
 * page knows, both ways stay as they were.
 */
export function waysOfDoor(
  stop: MachineStop,
  name: string | undefined,
  door: { readonly can: string; readonly way: string } | undefined,
): MachineStop {
  if (door === undefined || stop.ways === undefined) return stop;
  const { check: _check, ...known } = stop;
  const rest = { ...known, reference: stop.reference.replace(`${ENTRY_NAME_HINT} `, '') };
  if (door.can === 'press')
    return {
      ...rest,
      why: `This app is newer than ${the(name)}. One press updates it.`,
      ways: [
        {
          id: 'here',
          heading: 'Or in a terminal',
          note: `The same on ${the(name)} itself:`,
          command: UPDATE_DAEMON_COMMAND,
        },
      ],
    };
  if (door.way === 'mac') return { ...rest, ways: stop.ways.filter(way => way.id === 'installer') };
  // The Nix line is for Linux: a Mac gets the steps in words.
  if (door.way === 'mac-nix') return { ...rest, ways: [nixSteps(the(name))] };
  return stop;
}

/**
 * Which end state (if any) the machine at `daemon` is in right now. `undefined` means the machine's pages may draw: it is
 * connecting, connected and read, or a plugin alone is blocked. Opens a connection on the first ask, like every other read of
 * the runtime.
 */
export function stopOf(runtime: ShellRuntime, daemon: string): StopFacts | undefined {
  const paired = runtime.daemons.get(daemon);
  if (paired === undefined) return { kind: 'not-paired', machine: undefined };
  const machine = daemonTitle(paired);
  if (runtime.isReplaced(daemon)) return { kind: 'replaced', machine };
  if (runtime.isRefused(daemon)) return { kind: 'refused', machine };
  const connection = runtime.connection(daemon);
  const quiet = runtime.quiet(daemon);
  const since = quiet === undefined ? {} : { since: quiet.since };
  if (connection.kind === 'unreachable') return { kind: 'no-key', machine, ...since };
  // Dialling, or connected with no plugin list read or remembered: nothing was ever drawn, and the grace has run out. The page stops
  // waiting and says so; a machine with something drawn keeps its page and gets the thin bar instead.
  if (quiet?.long === true && !runtime.drawable(daemon) && runtime.wholeDaemonLine(daemon) === undefined)
    return { kind: 'silent', machine, since: quiet.since };
  if (connection.kind !== 'connected') return undefined;
  if (runtime.wholeDaemonLine(daemon) === undefined) return undefined;
  const inventory = connection.client.inventory;
  const detail = runtime.wholeDaemonDetail(daemon);
  const withDetail = detail === undefined ? {} : { detail };
  // The machine ended the session with its own "update this app" (`4426`): the same answer as a newer build, not a failed read.
  if (inventory?.kind === 'unreadable' && inventory.versionUnsupported === true)
    return { kind: 'needs-reload', machine, ...withDetail };
  if (connection.client.isFerretryFour) return { kind: 'ferretry-4', machine, ...withDetail };
  if (inventory?.kind === 'unreadable') {
    const refusal = inventory.refusal;
    return refusal === undefined
      ? {
          kind: 'unreadable',
          machine,
          ...withDetail,
          ...(inventory.relayRefused === true ? { relayRefused: true as const } : {}),
          ...(inventory.empty === true ? { empty: true as const } : {}),
          ...(inventory.placesTaken === true ? { placesTaken: true as const } : {}),
        }
      : {
          kind: 'turned-away',
          machine,
          status: refusal.status,
          ...(refusal.reason === undefined ? {} : { reason: refusal.reason }),
        };
  }
  const remedy = runtime.remedy(daemon);
  // Equal versions are told apart by the build stamp; with no stamp on either side nothing says which is older, so the
  // page names that instead of claiming the machine is newer.
  const daemonVersion = connection.client.daemonVersion;
  const sameVersion =
    daemonVersion !== undefined && compareVersions(runtime.appVersion, daemonVersion) === 0
      ? { sameVersion: daemonVersion }
      : {};
  if (remedy === 'update-daemon') return { kind: 'needs-update', machine, ...withDetail, ...sameVersion };
  if (remedy === 'same-build') return { kind: 'needs-reload', machine, ...withDetail, sameBuild: true };
  // Both stamps 0 (two source runs): the one case where nothing says which side is older.
  const unstamped = runtime.appBuild === 0 && connection.client.daemonBuild === 0;
  return { kind: 'needs-reload', machine, ...withDetail, ...(unstamped ? sameVersion : {}) };
}

/**
 * Where the stop page's "Connection settings" link goes: the bare recovery page, marked so it STAYS. Without the mark
 * `/settings` hands a person with another healthy machine selected to that machine's Settings, which is not the page the
 * link named (the stop belongs to a machine other than the selected one).
 */
export const STOP_SETTINGS_HREF = '/settings?from=stop';

/**
 * Whether these facts are the machine being newer than this app, which a newer app from this site repairs. Not when both
 * are one build, and not when nothing says which side is older: no newer app need ever come then.
 */
export const waitsForNewerApp = (facts: StopFacts): boolean =>
  facts.kind === 'needs-reload' && facts.sameBuild === undefined && facts.sameVersion === undefined;

/** Whether this address is the stop page's own link, which the recovery page must not redirect away from. */
export const cameFromStop = (search: string): boolean => new URLSearchParams(search).get('from') === 'stop';
