/**
 * Which pull request the Project panel has open beside a ferret's chat: kept for each ferret, on this device (the address
 * only: no text of a stranger's, no token). A stored value that does not parse as an address is no value, never trusted.
 */
import { GITHUB_LOGIN, GITHUB_REPO_NAME } from '../../../contract/index.ts';
import { parseRepoSegment } from '../../../contract/repo-segment.ts';
import type { PullAddress } from '../../lib/client.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const PREFIX = 'fy.project-side.open-pr:';

/** The key for one ferret on one machine (two machines may hold ferrets with the same id). */
export const openPrKey = (daemon: string, ferret: string): string => `${PREFIX}${JSON.stringify([daemon, ferret])}`;

/** Reads an address back from what was stored; `undefined` when it is not exactly an address. */
export function parseAddress(text: string | null): PullAddress | undefined {
  if (text === null) return undefined;
  try {
    const value = JSON.parse(text) as Partial<PullAddress> | null;
    if (value === null || typeof value !== 'object') return undefined;
    const { project, owner, name, number } = value;
    if (typeof project !== 'string' || !UUID.test(project)) return undefined;
    if (typeof owner !== 'string' || !GITHUB_LOGIN.test(owner)) return undefined;
    if (typeof name !== 'string' || !GITHUB_REPO_NAME.test(name)) return undefined;
    if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1) return undefined;
    return { project, owner, name, number };
  } catch {
    return undefined;
  }
}

/** The address a pull request link points to (`…/pulls/<project>/<owner~name>/<number>[/ci]`), or `undefined` for any other link. */
export function addressOfLink(to: string): PullAddress | undefined {
  const match = /\/pulls\/([^/?#]+)\/([^/?#]+)\/([1-9][0-9]{0,8})(?:\/ci)?\/?(?:[?#].*)?$/u.exec(to);
  if (match === null) return undefined;
  const [, project = '', segment = '', number = ''] = match;
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    return undefined;
  }
  const repo = parseRepoSegment(decoded);
  if (repo === undefined || !UUID.test(project)) return undefined;
  return { project, owner: repo.owner, name: repo.name, number: Number(number) };
}

const listeners = new Set<() => void>();
const changed = (): void => {
  for (const listener of [...listeners]) listener();
};

const read = (key: string): string | null => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};

/** The ferrets whose open PR was opened by a press in THIS visit (not one restored from the store after a reload). */
const pressed = new Set<string>();

/**
 * Keeps (or, with `undefined`, forgets) the open pull request of a ferret. A store that refuses leaves the panel working for
 * this visit. `byPress`: a person pressed to open it just now (Back may then close it); a restored one is never that.
 */
export function setOpenPull(
  daemon: string,
  ferret: string,
  address: PullAddress | undefined,
  { byPress = false }: { readonly byPress?: boolean } = {},
): void {
  const key = openPrKey(daemon, ferret);
  if (address !== undefined && byPress) pressed.add(key);
  else pressed.delete(key);
  try {
    if (address === undefined) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(address));
  } catch {
    /* kept for this visit only */
  }
  memory.set(key, address);
  changed();
}

/** What a refused store could not keep: the visit's own copy, so the press still opens. */
const memory = new Map<string, PullAddress | undefined>();

const current = (key: string): string | null => (memory.has(key) ? JSON.stringify(memory.get(key) ?? null) : read(key));

/** Subscribes to changes of any ferret's open PR (and of the store in another tab). Returns how to stop. */
export function subscribeOpenPull(notify: () => void): () => void {
  listeners.add(notify);
  window.addEventListener('storage', notify);
  return () => {
    listeners.delete(notify);
    window.removeEventListener('storage', notify);
  };
}

/** What is stored for this ferret now, as text (`null`: nothing). */
export const snapshotOpenPull = (daemon: string | undefined, ferret: string | undefined): string | null =>
  daemon === undefined || ferret === undefined ? null : current(openPrKey(daemon, ferret));

/** Whether a press of this visit opened this ferret's PR. */
export const openedByPress = (daemon: string | undefined, ferret: string | undefined): boolean =>
  daemon !== undefined && ferret !== undefined && pressed.has(openPrKey(daemon, ferret));

/** Forgets every ferret's open PR of one computer: its stored keys, the visit's memory and the presses (it was unpaired). */
export function forgetOpenPulls(daemon: string): void {
  const prefix = `${PREFIX}${JSON.stringify([daemon]).slice(0, -1)},`;
  try {
    for (const key of Object.keys(window.localStorage)) if (key.startsWith(prefix)) window.localStorage.removeItem(key);
  } catch {
    /* nothing stored that could be read */
  }
  for (const key of [...memory.keys()]) if (key.startsWith(prefix)) memory.delete(key);
  for (const key of [...pressed]) if (key.startsWith(prefix)) pressed.delete(key);
  changed();
}
