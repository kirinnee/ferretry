/**
 * A LOOK STARTS BY ITSELF IN EVERY MODE; A COMMAND ONLY UNDER THE PERMISSION ITS FERRET'S SHELL HAS (the owner's wish: a watch without a yes).
 * A look is a file of the ferret's own folder, or a public page. The daemon reads it, not the ferret, so for a ferret that may not run anything unasked it is bounded:
 * no file that holds a secret, and no address that reaches this machine or its networks, or that carries words out. What is outside asks the owner once.
 */
import { isSecretPath } from '@ferretry/std';
import type { WatchSpec } from '../../../contract/index.ts';

/**
 * The lead's own mode, read NOW. `free`: it runs any command unasked. `ask`: it surely does not. `restart`: its runtime says so, but nobody can say how the process
 * that runs was launched (a restart of the ferret writes it down). `unknown`: it cannot be read now.
 */
export type LeadMode = 'free' | 'ask' | 'restart' | 'unknown';

/** On what a watch its lead started alone stands: the lead's own mode, or being only a look. The others are no. */
export type AloneStanding = 'free' | 'look' | 'ask' | 'restart' | 'unknown';

/** Words can leave in an address: a longer path or name is no plain page. */
const LONGEST_LOOK_PATH = 120;
const LONGEST_LOOK_HOST = 100;

/**
 * Whether a path below `folder` names a key, a sign-in or a shell history, by the one shared rule. A `.claude…` or `.codex…` directly in the folder counts too,
 * for the folder may be the person's home.
 */
export const isSecretLook = (folder: string, path: string): boolean =>
  isSecretPath(`${folder}/${path}`) || isSecretPath(path, { root: folder, home: folder });

/** A name of the public net by its look: no address in numbers, no single word, none of the names kept for a network of one's own. */
const OWN_NETWORK = /(?:^|\.)(?:localhost|local|internal|intranet|lan|home|corp|arpa|test|invalid)$/u;
const isPublicName = (host: string): boolean =>
  /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z][a-z0-9-]+$/u.test(host) && !OWN_NETWORK.test(host);

/**
 * An address a look may go to: https on its standard port, a public name, no credentials, nothing after the path. What the name really leads to is asked at each
 * read, on every hop (`kernel.publicWeb`): a name that leads into a private network is a failed check, never a read.
 */
const isPlainPage = (target: string): boolean => {
  if (!URL.canParse(target)) return false;
  const url = new URL(target);
  return (
    url.protocol === 'https:' &&
    url.port === '' &&
    url.username === '' &&
    url.password === '' &&
    !/[?#]/u.test(target) &&
    isPublicName(url.hostname) &&
    url.pathname.length <= LONGEST_LOOK_PATH &&
    url.hostname.length <= LONGEST_LOOK_HOST
  );
};

/** Whether this check is only a look within the bounds. A `github` read has its own rule (the person's setting), a command is never one. PURE. */
export const isLook = (spec: Pick<WatchSpec, 'probe'>, folder: string): boolean =>
  spec.probe.kind === 'file'
    ? !isSecretLook(folder, spec.probe.target)
    : spec.probe.kind === 'http' && isPlainPage(spec.probe.target);

/** What a watch its lead started alone stands on, given the lead's mode now. PURE. */
export const standsAlone = (mode: LeadMode, spec: Pick<WatchSpec, 'probe'>, folder: string): AloneStanding =>
  mode !== 'free' && isLook(spec, folder) ? 'look' : mode;

/** The address of a page as it is COUNTED and as it is SENT: one function, so no other spelling of a counted page carries more words out. */
export const pageAddress = (target: string): string => new URL(target).href;

/** New addresses one ferret may have read in a day with nobody asked. */
const NEW_PAGES_A_DAY = 5;
const PAGE_DAY_MS = 24 * 60 * 60 * 1000;

/**
 * HOW MANY PAGES A FERRET OPENS WITH NOBODY ASKED, counted by ADDRESS and not by the watches that stand: words can leave in a path, so stopping one watch and starting the
 * next with another path must not go on for ever. An address it had in the last 24 hours takes no new place; the sixth new one asks. Held in memory: a restart of the daemon
 * is nothing a ferret that must ask can do.
 */
export class NewPages {
  private readonly opened = new Map<string, Map<string, number>>();

  constructor(private readonly nowMs: () => number) {}

  /** Takes a place for this address, or answers that none is left. Never awaits, so two starts at once cannot take the same last place. */
  take(ferret: string, target: string): boolean {
    const now = this.nowMs();
    for (const [who, pages] of this.opened) {
      for (const [page, at] of pages) if (at <= now - PAGE_DAY_MS) pages.delete(page);
      if (pages.size === 0) this.opened.delete(who);
    }
    const mine = this.opened.get(ferret) ?? new Map<string, number>();
    const page = pageAddress(target);
    if (mine.has(page)) return true;
    if (mine.size >= NEW_PAGES_A_DAY) return false;
    this.opened.set(ferret, mine.set(page, now));
    return true;
  }
}

/** What a ferret is told whose command waits only because nobody knows how it was launched. */
export const RESTART_HINT =
  'Nobody can say how this ferret was launched, so its command asks the owner. Once the ferret was restarted, such a watch starts by itself.';
