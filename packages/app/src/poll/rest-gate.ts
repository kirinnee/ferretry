/**
 * WHEN A READ ON A SHORT BEAT MAY SKIP ITS TURN. A page beside a ferret at rest asked the daemon the same questions every few
 * seconds and heard the same answers: over a relay those reads were nearly all of its traffic. The daemon's event feed says
 * when something changed, so a beat asks this gate first.
 *
 * NOTHING COMES LATER THAN BEFORE: the beat keeps its own pace while the feed is not live, beside a daemon that is not known
 * to announce all that a page reads (an older one: the page can be newer than the daemon), until a read has worked, and for
 * `restMs` after anything stirred (an event, an act of the person, the page shown again, a beat that met the feed away), so
 * a change that follows an event by some seconds, or that fell before the feed opened, is still met by the next beat. Only then
 * is a turn skipped, and still one read is made every `netMs`, for what no event says.
 */

/** How long after the last stir the beat keeps its own pace. */
export const REST_AFTER_MS = 30_000;
/** The one read that is still made while everything rests. */
export const REST_NET_MS = 60_000;

/** The event feed's liveness, as a plugin's client offers it (`PluginClient.feed`). */
export interface FeedLiveness {
  readonly isLive: () => boolean;
  readonly tellsAll?: () => boolean;
}

export interface RestGate {
  /** Something happened, or may have: the beat keeps its own pace again. */
  readonly stir: () => void;
  /** How the last read went: only a read that worked lets the next turns be skipped. */
  readonly answered: (worked: boolean) => void;
  /** Whether this beat should read: at rest, once every `netMs` (a minute when it is not named). */
  readonly due: (netMs?: number) => boolean;
}

export function restGate(feed: FeedLiveness | undefined, now: () => number = Date.now): RestGate {
  let stirredAt = now();
  let answeredAt: number | undefined;
  /** A clock that went backwards proves nothing about how long ago it was, so that counts as long ago. */
  const past = (since: number, ms: number): boolean => {
    const gone = now() - since;
    return gone < 0 || gone >= ms;
  };
  return {
    stir: () => {
      stirredAt = now();
    },
    answered: worked => {
      answeredAt = worked ? now() : undefined;
    },
    due: (netMs = REST_NET_MS) => {
      const told = feed?.isLive() === true && feed.tellsAll?.() === true;
      // What changed until the feed opens is told by nobody: the first opening is a return as well.
      if (!told) stirredAt = now();
      return !told || answeredAt === undefined || !past(stirredAt, REST_AFTER_MS) || past(answeredAt, netMs);
    },
  };
}
