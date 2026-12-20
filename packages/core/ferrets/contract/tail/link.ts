import { type Instant, InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import type { FerretId } from '../ids.ts';
import type { TailVersion } from './feed.ts';
import type { DeliverRequest, Unsubscribe } from './send.ts';

/**
 * The host link's side of the tail (FT-0): the words the daemon, the Tail host and the app share about a link that may
 * be down. The link itself is the kernel's (FT-4). TYPES ONLY here.
 */

/**
 * A request id as it crosses a host link: `<caller>/<id>`. The forwarder prefixes before it forwards (the link id on the
 * host side, the plugin id on the daemon side) and strips it from the answer, so two hosts never collide in a ledger.
 */
export type LinkedRequestId = `${string}/${string}`;

/** Whether the daemon can reach a Tail host right now. `since` is when it went that way, so "unreachable since 3:42 PM" needs nothing else. */
export type HostLinkState =
  | { readonly state: 'up'; readonly since: Instant }
  | { readonly state: 'down'; readonly since: Instant };

/** One ferret's newest record, as the Tail host holds it. */
export interface TailResume {
  readonly ferretId: FerretId;
  readonly version: TailVersion;
}

/**
 * What a Tail host says when a link returns. `boot` names its start: a different boot than the daemon saw last means
 * every register it held is stale. The daemon's mirror then asks only for what is newer than each `resume` version.
 */
export interface HostReturn {
  readonly boot: string;
  readonly resume: readonly TailResume[];
}

/**
 * WHEN A LINK DROPS (FT-10, H18): what the daemon says and does about a Tail host it cannot reach. TYPES ONLY here; the
 * daemon's `link-state` library implements {@link LinkStatePort} and FT-24 (a ferret on another server) and the app's
 * status chip read it.
 */

/** Which Tail host a ferret lives under: the id of the linked host (the gate's host id), never a name or an address. */
export type TailHostId = string;

/** One host's link as the daemon last saw it. */
export interface HostReach {
  readonly host: TailHostId;
  readonly link: HostLinkState;
}

/**
 * One send that was held because its host could not be reached. The attempt is `prepared` and stays so: it is never
 * `handed` while the link is down (H18), and it is handed once, in the order it was held, when the link returns.
 */
export interface HeldSend {
  readonly host: TailHostId;
  readonly ferretId: FerretId;
  readonly request: DeliverRequest;
  readonly heldAt: Instant;
}

/**
 * What one try to hand an attempt to a host came to: it went, it was held until the link returns (`since`: the instant it
 * was held), or it was refused with nothing left (the host's hold is full, or the host was removed) and the ledger settles
 * it `refused`.
 */
export type HandOutcome =
  | { readonly outcome: 'handed' }
  | { readonly outcome: 'held'; readonly since: Instant }
  | { readonly outcome: 'refused'; readonly reason: string };

/**
 * The chip on a ferret's row. `none` for a ferret on this machine or whose host is reachable; `unreachable` says since
 * when and how many sends wait (the app writes "Machine unreachable since 3:42 PM" in the owner's zone).
 */
export const LinkChipSchema = z.discriminatedUnion('show', [
  z.strictObject({ show: z.literal('none') }),
  z.strictObject({ show: z.literal('unreachable'), since: InstantSchema, held: z.number().int().nonnegative() }),
]);
export type LinkChip = z.infer<typeof LinkChipSchema>;

/** A host id's shape: the id a host key is registered under (1 to 64 of `A-Z a-z 0-9 _ . -`; never `/`, so `tails@<host>` is one name). */
export const TailHostIdSchema = z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/u, 'not a host id');

export interface LinkStatePort {
  /** The host's link now. A host the daemon has not heard from is `down` since the daemon started. */
  reach(host: TailHostId): HostLinkState;
  /** The chip for a ferret whose host is `host`; a ferret on this machine passes `undefined`. */
  chip(host: TailHostId | undefined): LinkChip;
  /** Hands the attempt to the host while its link is up; while it is down, holds it `prepared` instead. */
  deliver(host: TailHostId, ferretId: FerretId, request: DeliverRequest): Promise<HandOutcome>;
  /** The sends waiting on a host, oldest first (every host's when none is named). */
  held(host?: TailHostId): readonly HeldSend[];
  /** The host was revoked: its held sends are settled `refused` and dropped, its chip goes, and it is handed nothing more. */
  forget(host: TailHostId): Promise<void>;
  /** Hears each link change, once per change. */
  onChange(listener: (reach: HostReach) => void): Unsubscribe;
}
