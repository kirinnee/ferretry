import type { Instant } from '@ferretry/std';
import type { FerretId } from '../ids.ts';
import type { TailVersion } from './feed.ts';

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
