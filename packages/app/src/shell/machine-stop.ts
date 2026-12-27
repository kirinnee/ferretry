import { nixLine, PREVIEW_INSTALLER, UPDATE_LINE } from '@ferretry/std';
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

/** Another way to update, under "It did not work": when it is the right one, what it does, and its line. */
interface StopWay {
  readonly id: 'installer' | 'nix' | 'here';
  /** When this way is the right one. */
  readonly heading: string;
  /** What the line does, in plain words (and nothing the line does not do). */
  readonly note: string;
  /** The line; `undefined` when the note gives the steps in words. */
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
  /** Everything a person needs only when the one line or the button did not do it: closed, under "It did not work". */
  readonly trouble?: { readonly note?: string; readonly ways: readonly StopWay[] };
  readonly primary: { readonly action: StopAction; readonly label: string };
  /** A small line for a person helping: the code or the piece, never in the headline. */
  readonly reference: string;
}

/**
 * The repair for a machine on the same version number but an older build is `UPDATE_LINE` (`@ferretry/std`, the one spelling): it runs a
 * script that finds out itself how Ferretry was installed, copies the data, updates and starts Ferretry. That machine's own `fy update` may
 * be too old to do it. The page asks no question: everything else, a Mac above all, is under "It did not work".
 */
const oneLine = (name: string): string =>
  `Run this in a terminal on ${name}: it keeps a copy of your data, then updates and starts Ferretry.`;

/** A Mac with the install line: the installer itself (`install-lines.ts`). It makes no copy, and says so before the line. */
const macInstaller = (name: string): StopWay => ({
  id: 'installer',
  heading: 'On a Mac, installed with the install line',
  note: `This makes no copy of your data. To keep one, first run fy daemon stop and copy the folder ~/.ferretry. The pairing link at the end is not needed: press Ctrl+C. ${runOn(name)}`,
  command: PREVIEW_INSTALLER,
});

/** A Mac with Nix, in words: the script of the one line is for Linux. */
const macNix = (name: string): StopWay => ({
  id: 'nix',
  heading: 'On a Mac, installed with Nix',
  note: `Run these on ${name}, one after the other: stop the daemon with fy daemon stop, copy the folder ~/.ferretry to a new name next to it, update the Ferretry entry of your nix profile (find its name with ${nixLine('profile list')}) with ${nixLine('profile upgrade --refresh <name>')}, then start the daemon again with fy daemon restart.`,
});

/** The first words under "It did not work". */
const LINE_SAYS_WHY =
  'The last row the line prints says what is wrong and what to do. If it says that Ferretry is updated, wait two minutes, then press Reload. Your data is in another folder than ~/.ferretry? Run export FY_HOME=<that folder> in that terminal first.';

/** What the page of a machine that is, or may be, behind shows when the version numbers are equal. */
const updateByLine = (name: string): Pick<MachineStop, 'command' | 'trouble'> => ({
  command: UPDATE_LINE,
  trouble: { note: LINE_SAYS_WHY, ways: [macInstaller(name), macNix(name)] },
});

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
        // On one version number the build stamp is what showed it is older.
        // Bare `fy update` (versions differ) makes no copy: it stays until the updater with the copy inside has landed, before 5.0.1.
        ...(facts.sameVersion === undefined
          ? {
              why: `This app is newer than ${name}. Update it, then press Reload if this page is still here.`,
              next: runOn(name),
              command: UPDATE_DAEMON_COMMAND,
            }
          : { why: oneLine(name), ...updateByLine(name) }),
        primary: { action: 'reload', label: 'Reload' },
        reference: buildReference(facts.detail),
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
          next: oneLine(name),
          ...updateByLine(name),
          primary: { action: 'reload', label: 'Reload' },
          reference: buildReference(facts.detail),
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
 * What the full page says of the press. "One press updates it" only where there is something to press (or the door does not say): while the
 * newer program is still being published it says so, and when the computer could not look at all it promises no button.
 */
const pressWords = (machine: string, behind: boolean | null | undefined): string =>
  behind === false
    ? `This app is newer than ${machine}. The new version is being made ready.`
    : behind === null
      ? `This app is newer than ${machine}.`
      : `This app is newer than ${machine}. One press updates it.`;

/**
 * The page once the machine's update door has said how it was installed. A machine that can be updated by a press shows only the button; its
 * command goes under "It did not work". A Mac gets its own way in place of the line, which is for Linux. Without a door the page stays.
 */
export function waysOfDoor(
  stop: MachineStop,
  name: string | undefined,
  door: { readonly can: string; readonly way: string; readonly behind?: boolean | null } | undefined,
): MachineStop {
  if (door === undefined || stop.trouble === undefined) return stop;
  const { command: _command, next: _next, ...rest } = stop;
  if (door.can === 'press')
    return {
      ...rest,
      why: pressWords(the(name), door.behind),
      trouble: {
        ways: [
          {
            id: 'here',
            heading: 'Update in a terminal',
            note: `The same on ${the(name)} itself:`,
            command: UPDATE_DAEMON_COMMAND,
          },
        ],
      },
    };
  const own = door.way === 'mac' ? macInstaller(the(name)) : door.way === 'mac-nix' ? macNix(the(name)) : undefined;
  if (own === undefined) return stop;
  return {
    ...rest,
    why: `This app is newer than ${the(name)}. Update it, then press Reload.`,
    next: own.note,
    ...(own.command === undefined ? {} : { command: own.command }),
    trouble: { ways: [] },
  };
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
