/**
 * A MACHINE'S OPEN REQUESTS AS ONE STACK ("3 requests wait") — the worker's half of the Requests notification group (point 180).
 *
 * WHAT IT DOES. A Request's push (kind `request`) keeps its own tag and its own plain line, as before. From the SECOND open Request of a
 * machine on this device the worker shows ONE line instead, "<machine> · N requests wait": a number and nothing else (no ferret, account,
 * site or command: a Request's words name none, on purpose, and a count adds none). The stack lives under one fixed tag per machine and
 * carries its members in its own `data`, so the worker reads what is open from the notifications the browser lists, never from memory.
 *
 * - **A new Request of another act sounds, also into the stack** (`renotify`); the same one again (its tag already a member) is a twin and
 *   sounds nothing.
 * - **N is what stands after this line is up**, counted from the members, never +1 per push: two pushes in one second say 2 and 3 because
 *   showing and clearing run one at a time (`RecentlyCleared.serial`).
 * - **A press opens the OLDEST one that still waits**: the stack's own page and tag are its oldest member's. A Request answered meanwhile
 *   elsewhere opens a page that says "already answered", never an empty window (the page's own rule).
 * - **A clear takes only its own tag out.** N-1 is shown silently; one left is its own plain line again; none left, the stack goes the way
 *   a closed line goes today (closed, or the quiet "Handled" line where the push service needs a push to show something): no second way.
 *
 * THE LIMIT, SAID PLAINLY. The count is what this device's notification list holds. A line somebody wiped away by hand still waits at the
 * machine, so the stack may say FEWER than are open, never more. It becomes the machine's own count once the daemon sends one.
 */

import { notificationBrand, type PushMachine, UNVERIFIED_LABEL } from './notifications.ts';
import { type ShownPush, shownTag, showGroupedNotification } from './notify-group.ts';
import type { ClearRegistration, ShownNotification } from './push-clear.ts';

/** The un-namespaced tag the one stack of a machine goes under. */
export const REQUEST_STACK_TAG = 'requests-open';
/** The most members one stack keeps: a bound on the data a notification carries, not on how many Requests may wait. */
const STACK_MEMBERS_MAX = 50;
/** The stack's one line under its title. It names nothing. */
export const STACK_BODY = 'Tap to open the oldest one.';

/** One open Request, as the stack remembers it: enough to show its own plain line again when it is the last one. */
export interface StackMember {
  /** The daemon's own tag of the Request's push (un-namespaced). */
  readonly tag: string;
  readonly url: string;
  readonly title: string;
  readonly body: string;
  /** When its line was shown, milliseconds: the order "oldest" is read in. */
  readonly at: number;
}

type Registration = Pick<ClearRegistration, 'getNotifications' | 'showNotification'>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

const asMember = (value: unknown): StackMember | undefined => {
  if (!isRecord(value)) return undefined;
  const { tag, url, title, body, at } = value;
  return typeof tag === 'string' &&
    typeof url === 'string' &&
    typeof title === 'string' &&
    typeof body === 'string' &&
    typeof at === 'number'
    ? { tag, url, title, body, at }
    : undefined;
};

const labelOf = (machine: PushMachine | null): string => (machine === null ? UNVERIFIED_LABEL : machine.label);
const stackTagOf = (machine: PushMachine | null): string => shownTag(REQUEST_STACK_TAG, machine);

/** What this machine has open on this device: the members oldest first, the plain lines that are one each, and the stack line. */
export interface OpenRequests {
  readonly members: readonly StackMember[];
  /** The stack was cut at its member bound once: more wait than it holds, and its line says "N+". */
  readonly more: boolean;
  readonly singles: readonly ShownNotification[];
  readonly stack: ShownNotification | undefined;
}

export const readOpenRequests = async (
  registration: Pick<ClearRegistration, 'getNotifications'>,
  machine: PushMachine | null,
): Promise<OpenRequests> => {
  const own = shownTag('', machine);
  const members = new Map<string, StackMember>();
  const singles: ShownNotification[] = [];
  let stack: ShownNotification | undefined;
  let more = false;
  for (const shown of await registration.getNotifications()) {
    if (shown.tag === undefined || !shown.tag.startsWith(own) || !isRecord(shown.data) || shown.data.kind !== 'request')
      continue;
    if (shown.tag === stackTagOf(machine)) {
      stack = shown;
      more = shown.data.more === true;
      for (const raw of Array.isArray(shown.data.members) ? shown.data.members : []) {
        const member = asMember(raw);
        if (member !== undefined) members.set(member.tag, member);
      }
      continue;
    }
    const tag = text(shown.data.tag);
    const url = text(shown.data.url);
    // A line that cannot be named is left alone: it is neither counted nor closed.
    if (tag === undefined || url === undefined) continue;
    singles.push(shown);
    members.set(tag, {
      tag,
      url,
      title: text(shown.data.title) ?? '',
      body: text(shown.data.latestBody) ?? '',
      at: typeof shown.timestamp === 'number' ? shown.timestamp : 0,
    });
  }
  return { members: [...members.values()].sort((a, b) => a.at - b.at), more, singles, stack };
};

/** The stack line for these members (oldest first). `sound` for a new Request; quiet for a count that only went down. */
const showStack = async (
  registration: Registration,
  machine: PushMachine | null,
  members: readonly StackMember[],
  sound: boolean,
  wasCut = false,
): Promise<void> => {
  const kept = members.slice(0, STACK_MEMBERS_MAX);
  const oldest = kept[0];
  if (oldest === undefined) return;
  // Cut at the bound once, the number stays honest from then on: "50+" and, as they are answered, "49+".
  const more = wasCut || members.length > STACK_MEMBERS_MAX;
  await registration.showNotification(`${labelOf(machine)} · ${kept.length}${more ? '+' : ''} requests wait`, {
    ...notificationBrand(),
    body: STACK_BODY,
    tag: stackTagOf(machine),
    renotify: sound,
    requireInteraction: true,
    silent: !sound,
    ...(sound ? { vibrate: [200, 100, 200] } : {}),
    data: {
      kind: 'request',
      stack: true,
      url: oldest.url,
      tag: oldest.tag,
      count: kept.length,
      members: kept,
      ...(more ? { more } : {}),
    },
  } as NotificationOptions);
};

/**
 * One Request's push, shown: its own plain line while it is the only one open, else the stack. A Request already open under its tag (a
 * transport twin, or the same one raised again) shows nothing and sounds nothing.
 */
export const showRequest = async (
  registration: Registration,
  shown: ShownPush,
  machine: PushMachine | null,
  now: number = Date.now(),
): Promise<'shown' | 'duplicate'> => {
  if (shown.daemonTag === undefined || shown.tag === undefined)
    return await showGroupedNotification(registration, shown);
  const open = await readOpenRequests(registration, machine);
  if (open.members.some(member => member.tag === shown.daemonTag)) return 'duplicate';
  if (open.members.length === 0) return await showGroupedNotification(registration, shown);
  const members = [
    ...open.members,
    { tag: shown.daemonTag, url: shown.url, title: shown.title, body: shown.body, at: now },
  ];
  // The stack is up first: where a push must show something, it is that something. Then the plain lines it replaces come down.
  await showStack(registration, machine, members, true, open.more);
  for (const single of open.singles) single.close();
  return 'shown';
};

/** What a clear leaves of a stack: the line itself and the members that still wait. */
export interface StackAfter {
  readonly tag: string;
  readonly more: boolean;
  readonly notification: ShownNotification;
  readonly remaining: readonly StackMember[];
}

/** The stack as it stands once these daemon tags are taken out, or `undefined` when there is none or none of them is in it. */
export const stackAfter = async (
  registration: Pick<ClearRegistration, 'getNotifications'>,
  machine: PushMachine | null,
  clearedDaemonTags: readonly string[],
  shownBy?: number,
): Promise<StackAfter | undefined> => {
  const open = await readOpenRequests(registration, machine);
  if (open.stack === undefined) return undefined;
  const cleared = new Set(clearedDaemonTags);
  // With `shownBy` (the page's own close) a member shown after that moment is a newer Request and stays, as a newer plain line does.
  const goes = (member: StackMember): boolean =>
    cleared.has(member.tag) && (shownBy === undefined || (member.at > 0 && member.at <= shownBy));
  if (!open.members.some(goes)) return undefined;
  return {
    tag: stackTagOf(machine),
    more: open.more,
    notification: open.stack,
    remaining: open.members.filter(member => !goes(member)),
  };
};

/**
 * Puts the stack right once members left it, silently: N-1 under the same tag; the last one back as its own plain line (and the
 * stack closed). With none left the caller's plan took the stack line itself, so there is nothing to do here.
 */
export const restack = async (
  registration: Registration,
  machine: PushMachine | null,
  after: StackAfter,
): Promise<void> => {
  const [only, second] = after.remaining;
  if (only === undefined) return;
  if (second !== undefined || after.more) {
    await showStack(registration, machine, after.remaining, false, after.more);
    return;
  }
  await registration.showNotification(only.title, {
    ...notificationBrand(),
    body: only.body,
    tag: shownTag(only.tag, machine),
    renotify: false,
    requireInteraction: true,
    silent: true,
    data: { kind: 'request', url: only.url, count: 1, latestBody: only.body, tag: only.tag, title: only.title },
  } as NotificationOptions);
  after.notification.close();
};

/**
 * A TAP ON THE STACK. The browser closes the line that was tapped, and for a stack that line is the only sign of every Request that
 * waits, so the ones the tap did not open are put up again at once, silently: N-1 under the stack's tag, or the last one as its own plain
 * line. The tap opened the oldest member; its own line is gone, as a plain line is on a tap.
 */
export const stackAfterTap = async (
  registration: Registration,
  machine: PushMachine | null,
  tapped: unknown,
  /** A Request a clear took down since the tap (`RecentlyCleared`): it is not put up again. */
  gone: (daemonTag: string) => boolean = () => false,
): Promise<void> => {
  if (!isRecord(tapped) || tapped.stack !== true || !Array.isArray(tapped.members)) return;
  const members = tapped.members.map(asMember).filter((member): member is StackMember => member !== undefined);
  members.sort((a, b) => a.at - b.at);
  const [, ...later] = members;
  const rest = later.filter(member => !gone(member.tag));
  if (rest.length === 0) return;
  // The tapped line is closed already; the dummy keeps `restack` from closing anything twice.
  await restack(registration, machine, {
    tag: stackTagOf(machine),
    more: tapped.more === true,
    notification: { close: () => undefined },
    remaining: rest,
  });
};
