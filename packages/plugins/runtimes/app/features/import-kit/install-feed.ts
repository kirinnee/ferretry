/**
 * THE ONE READ A PAGE OF INSTALL CARDS SHARES (per machine, never per card).
 *
 * A page can draw many install cards (Add a login lists every tool, the setup lists every ticked one). Each card used to read the scan
 * when it opened and ask for the install progress every 1.5 s for ever, so seven cards made seven reads and about five requests a second,
 * also from a card that drew nothing. Now:
 *
 *  - {@link readScanShared}: cards that open together share ONE scan read per machine (a read in flight, or one answered a moment ago,
 *    is handed to the next asker); a press of "Try again" or an install that ended asks the machine afresh.
 *  - {@link installFeedOf}: ONE timer per machine asks for the progress. It runs only while a card WANTS it (a card whose tool is
 *    missing and can be installed), quick (the card's own pace) while something installs here or a card has a press in hand, otherwise
 *    once on open and then at most every {@link IDLE_MS}. It stops while the page is hidden and reads again when it shows.
 *
 * Pure of React: the cards own their state, the feed only delivers what the daemon said, in order.
 */
import { daemonOfClient } from '@ferretry/app';
import { ToolInstallProgressSchema } from '../../../contract/index.ts';
import type { RuntimesClient } from '../../lib/client.ts';
import type { Progress } from './install-watch.ts';

const SCAN_ROUTE = 'GET /v1/runtimes/setup/scan' as const;
const PROGRESS_ROUTE = 'GET /v1/runtimes/machine/tools/install/progress' as const;

/** How often a feed asks while nothing installs and nobody pressed: an install started on another device is found within this. */
const IDLE_MS = 15_000;
/** A scan read answered this recently is handed to a card that opens now, instead of reading again. */
const SCAN_SHARED_MS = 2_000;
/** A progress read this recent is handed to a card that starts wanting it now, instead of reading again. */
const FRESH_MS = 1_000;

const machineOf = (client: RuntimesClient): object | string => daemonOfClient(client) ?? client;

interface SharedScan {
  readonly at: number;
  readonly read: Promise<unknown>;
  settled: boolean;
}
const SCANS = new Map<object | string, SharedScan>();

/**
 * The scan answer of `client`'s machine (the raw answer: the caller parses it), quiet. Cards that open together get one read.
 * `fresh` asks the machine again (a press, or an install that ended) and is the new shared read for whoever asks next.
 * `'confirm'` is fresh too, and the one read here that may show the passkey prompt: the person pressed "Confirm it’s you" for it.
 */
export function readScanShared(
  client: RuntimesClient,
  fresh: boolean | 'confirm' = false,
  now: number = Date.now(),
): Promise<unknown> {
  const machine = machineOf(client);
  const held = SCANS.get(machine);
  if (held !== undefined && fresh === false && (!held.settled || now - held.at < SCAN_SHARED_MS)) return held.read;
  const read = client.call(SCAN_ROUTE, { quiet: fresh !== 'confirm' });
  const made: SharedScan = { at: now, read, settled: false };
  SCANS.set(machine, made);
  read.then(
    () => {
      made.settled = true;
    },
    () => {
      made.settled = true;
      // A failed read is never handed on: the next card asks again.
      if (SCANS.get(machine) === made) SCANS.delete(machine);
    },
  );
  return read;
}

/**
 * One answer of the feed. `seq` is the number the read was given when it was SENT (not when it answered): a card that has seen a start
 * or an end of its own request ignores every answer numbered at or below the feed's count at that moment, as the model does for its own
 * reads (install-watch.ts), so a read sent before the failure cannot bring the failed tool back as "running".
 */
type ProgressRead =
  | { readonly kind: 'read'; readonly progress: Progress; readonly at: number; readonly seq: number }
  | { readonly kind: 'lost'; readonly at: number; readonly seq: number };

export interface FeedMember {
  /** Whether this card needs the progress now (its tool is missing and can be installed). A card that wants nothing costs nothing. */
  readonly want: (wants: boolean) => void;
  /** Whether this card has a press in hand (an install of its own is out or waiting): the feed asks quickly while any does. */
  readonly busy: (busy: boolean) => void;
  /** The number of the newest read SENT so far (0 before any): every answer numbered at or below it was asked before this moment. */
  readonly sent: () => number;
  /** Ask now; resolves once the answer has been delivered (also when it is the read already in flight). */
  readonly poke: () => Promise<void>;
  readonly leave: () => void;
}

interface Member {
  wants: boolean;
  isBusy: boolean;
  readonly fastMs: number;
  readonly onRead: (read: ProgressRead) => void;
}

export interface InstallFeed {
  /** Join the machine's feed. `fastMs` is the pace while something installs; `onRead` gets every answer, in order. */
  readonly join: (options: { readonly fastMs: number; readonly onRead: (read: ProgressRead) => void }) => FeedMember;
}

const FEEDS = new Map<object | string, ReturnType<typeof makeFeed>>();

function makeFeed(client: RuntimesClient, drop: () => void) {
  const members = new Set<Member>();
  let last: ProgressRead | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | undefined;
  /** Counted when a read is SENT. */
  let sentCount = 0;

  const hidden = (): boolean => typeof document !== 'undefined' && document.visibilityState === 'hidden';
  const wanting = (): Member[] => [...members].filter(member => member.wants);

  const clearTimer = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };

  const deliver = (read: ProgressRead): void => {
    last = read;
    for (const member of wanting()) member.onRead(read);
  };

  const run = (): Promise<void> => {
    if (inFlight !== undefined) return inFlight;
    clearTimer();
    sentCount += 1;
    const seq = sentCount;
    const started = (async (): Promise<void> => {
      let read: ProgressRead;
      try {
        const progress = ToolInstallProgressSchema.parse(await client.call(PROGRESS_ROUTE, { quiet: true }));
        read = { kind: 'read', progress, at: Date.now(), seq };
      } catch {
        read = { kind: 'lost', at: Date.now(), seq };
      }
      inFlight = undefined;
      deliver(read);
      plan();
    })();
    inFlight = started;
    return started;
  };

  /** What is next: nothing (no card wants it, or the page is hidden), or one read after the pace this moment asks for. */
  const plan = (): void => {
    clearTimer();
    const wants = wanting();
    if (wants.length === 0 || hidden() || inFlight !== undefined) return;
    const quick = wants.some(member => member.isBusy) || (last?.kind === 'read' && last.progress.running);
    const pace = quick ? Math.min(...wants.map(member => member.fastMs)) : IDLE_MS;
    const wait = Math.max(1, pace - (last === undefined ? pace : Date.now() - last.at));
    timer = setTimeout(() => void run(), wait);
  };

  const onVisible = (): void => {
    if (hidden()) clearTimer();
    else if (wanting().length > 0) void run();
  };
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);

  /** A card that starts wanting the progress gets a read of the last second, or one read now (shared with the cards that open with it). */
  const arrived = (member: Member): void => {
    if (hidden()) return;
    if (last !== undefined && Date.now() - last.at < FRESH_MS) member.onRead(last);
    else void run();
  };

  const retire = (): void => {
    clearTimer();
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
    drop();
  };

  return {
    join: ({ fastMs, onRead }: { fastMs: number; onRead: (read: ProgressRead) => void }): FeedMember => {
      const member: Member = { wants: false, isBusy: false, fastMs, onRead };
      members.add(member);
      return {
        want: wants => {
          if (member.wants === wants) return;
          member.wants = wants;
          if (wants) arrived(member);
          else plan();
        },
        busy: busy => {
          if (member.isBusy === busy) return;
          member.isBusy = busy;
          plan();
        },
        sent: () => sentCount,
        // A read already out may have been sent before the press answered: the answer wanted is one sent after it.
        poke: async () => {
          if (inFlight !== undefined) await inFlight;
          await run();
        },
        leave: () => {
          members.delete(member);
          if (members.size === 0) {
            retire();
            return;
          }
          plan();
        },
      };
    },
  };
}

/** The feed of `client`'s machine: one per machine, made when the first card joins and gone when the last one leaves. */
export function installFeedOf(client: RuntimesClient): InstallFeed {
  const machine = machineOf(client);
  return {
    join: options => {
      let feed = FEEDS.get(machine);
      if (feed === undefined) {
        const made = makeFeed(client, () => {
          if (FEEDS.get(machine) === made) FEEDS.delete(machine);
        });
        FEEDS.set(machine, made);
        feed = made;
      }
      return feed.join(options);
    },
  };
}
