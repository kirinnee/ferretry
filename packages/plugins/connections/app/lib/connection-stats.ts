/**
 * LIVE CONNECTION STATS: what this browser already knows about the link, read out as a few plain numbers.
 *
 * NOTHING HERE PROBES THE LINK. Every input is something the session or the detector already had: the carrier's own
 * 5 s `fy-ping` (sent, and answered with a measured round trip), the drops the drop log keeps, and the size of every
 * message the session already sent or received. Reading the stats spends no bytes.
 *
 * THE NUMBERS, and what each one is honest about:
 * - ping: the newest answered round trip, and the median of the few before it (the detector's own median);
 * - MISSED PINGS: the share of recent pings that were not answered. It is a proxy and says so: a WebSocket or data channel
 *   is reliable, so a lost packet is resent and shows up as a slow ping, never as a missing one — this is "the link went
 *   quiet", not packet loss. (On WebRTC the path itself reports a real loss figure: `WebRtcCarrier.lossPercent` in
 *   `webrtc-carrier.ts`.)
 * - drops: sessions this browser lost in the last hour, a cut that ended several sessions at once counted once;
 * - throughput: bytes the session carried in and out over the last {@link THROUGHPUT_WINDOW_MS}.
 *
 * A reading is a pure function of what was recorded and the clock it is given, so a suite drives it with none.
 */

import type { RelayLeg } from '../../contract/index.ts';
import type { CarrierDrop } from './carrier-drops.ts';
import type { ConnectionMethod } from './connection.ts';
import { median, outagesOf, RTT_STALE_MS } from '../features/link-quality/detector.ts';

/** How many of the newest answered pings the median is taken over. */
const MEDIAN_SAMPLES = 5;
/** The pings the missed-ping share is counted over. */
const MISSED_WINDOW_MS = 5 * 60_000;
/** A ping this young has had no fair chance to be answered on a slow link, so it is not counted yet. */
export const MISSED_GRACE_MS = 10_000;
/** Fewer pings than this in the window say nothing: "no figure yet" beats a percentage of two. */
const MISSED_MIN_PINGS = 3;
/** How far back drops are counted. */
export const DROPS_WINDOW_MS = 60 * 60_000;
/**
 * How long the machine's relay sample is trusted after an ordinary carriers read delivered it. Showing the figures never
 * asks for one (that would wake the rendezvous and could dial), so a sample older than this is simply not used.
 */
export const RELAY_LEG_STALE_MS = 60_000;
/** The span the throughput is averaged over. */
export const THROUGHPUT_WINDOW_MS = 10_000;

/** Everything one reading says. Every figure is `undefined` where there is not yet enough to say it. */
export interface ConnectionStats {
  /** The carrier the newest ping or message crossed. */
  readonly carrier: ConnectionMethod['kind'] | undefined;
  /** The newest answered round trip, while it is still fresh. On a relay with the machine's own leg known, the two summed. */
  readonly pingMs: number | undefined;
  /** The median of the newest fresh answered round trips (on such a relay, summed with the machine's median). */
  readonly medianMs: number | undefined;
  /** True when {@link pingMs} and {@link medianMs} include the machine's own leg to Cloudflare, not only this device's. */
  readonly relayLegIncluded: boolean;
  /** Whole percent of recent pings that went unanswered. */
  readonly missedPercent: number | undefined;
  /** Sessions lost in the last hour (one outage counts once). */
  readonly drops: number;
  /** Bytes per second carried in and out over the last {@link THROUGHPUT_WINDOW_MS}. */
  readonly inBytesPerSecond: number;
  readonly outBytesPerSecond: number;
}

interface Answer {
  /** When it arrived. */
  readonly at: number;
  readonly ms: number;
  /** The relay it was taken on; absent on every other carrier, so a relay figure never pools another path's samples. */
  readonly relay: string | undefined;
}

/** What is kept for one machine: bounded by the windows above, never by a count the caller controls. */
interface Held {
  kind: ConnectionMethod['kind'] | undefined;
  /** When the carrier was last named, so the newest of several machines wins. */
  kindAt: number;
  /** The relay the newest ping or message crossed, while the carrier is a relay. */
  relay: string | undefined;
  pings: number[];
  answers: Answer[];
  /** What the machine last said its own leg to each relay is (by that relay's address), and when this device heard it. */
  legs: Map<string, { readonly at: number; readonly nowMs: number; readonly medianMs: number }>;
  /** Bytes per whole second: key is the second's start (epoch ms). */
  traffic: Map<number, { inBytes: number; outBytes: number }>;
}

/** The UTF-8 size of a text message, without allocating it. */
export const utf8Length = (text: string): number => {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit <= 0xdbff) {
      // A surrogate pair is one 4-byte character; a lone surrogate is encoded as U+FFFD (3 bytes).
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
};

export interface ConnectionStatsDependencies {
  readonly now: () => number;
  /** The drop log, as it is read. */
  readonly drops: { readonly snapshot: () => readonly CarrierDrop[] };
}

/** The ping and traffic the sessions report, and the readings taken of them. */
export class ConnectionStatsLog {
  readonly #records = new Map<string, Held>();

  constructor(private readonly deps: ConnectionStatsDependencies) {}

  /** A `fy-ping` was sent on a session to `daemonId` over `kind`. */
  pinged(daemonId: string, kind: ConnectionMethod['kind'], relay?: string): void {
    const record = this.#record(daemonId, kind, relay);
    record.pings.push(this.deps.now());
    this.#prune(record);
  }

  /** A `fy-pong` came back after `ms`: the ping it answers is now answered. */
  ponged(daemonId: string, kind: ConnectionMethod['kind'], ms: number, relay?: string): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    const record = this.#record(daemonId, kind, relay);
    record.answers.push({ at: this.deps.now(), ms, relay: kind === 'relay' ? relay : undefined });
    this.#prune(record);
  }

  /**
   * The machine's own legs to its relays, as a carriers read this device ALREADY made delivered them (the stored set's
   * refresh, or the Connection panel opening). It only stores: nothing here asks for anything, so showing the figures can
   * never start a request, dial or fallback. Each answer replaces the last, so a relay the machine stopped naming is dropped.
   */
  heardRelayLegs(daemonId: string, legs: readonly RelayLeg[]): void {
    const record = this.#records.get(daemonId) ?? this.#empty();
    const at = this.deps.now();
    record.legs = new Map(legs.map(leg => [leg.url, { at, nowMs: leg.nowMs, medianMs: leg.medianMs }]));
    this.#records.set(daemonId, record);
  }

  /** The session carried `bytes` in or out. */
  carried(
    daemonId: string,
    kind: ConnectionMethod['kind'],
    direction: 'in' | 'out',
    bytes: number,
    relay?: string,
  ): void {
    if (!Number.isFinite(bytes) || bytes <= 0) return;
    const record = this.#record(daemonId, kind, relay);
    const now = this.deps.now();
    const second = Math.floor(now / 1_000) * 1_000;
    const bucket = record.traffic.get(second) ?? { inBytes: 0, outBytes: 0 };
    if (direction === 'in') bucket.inBytes += bytes;
    else bucket.outBytes += bytes;
    record.traffic.set(second, bucket);
    this.#prune(record);
  }

  /** One machine's stats, or — with no machine — the whole device's: every machine's pings, drops and bytes together. */
  read(daemonId?: string): ConnectionStats {
    const now = this.deps.now();
    const records =
      daemonId === undefined ? [...this.#records.values()] : [this.#records.get(daemonId)].filter(r => r !== undefined);
    const drops = this.deps.drops
      .snapshot()
      .filter(drop => (daemonId === undefined || drop.daemonId === daemonId) && now - drop.at <= DROPS_WINDOW_MS);
    const newest = records.reduce<Held | undefined>(
      (best, record) =>
        record.kind !== undefined && (best === undefined || record.kindAt > best.kindAt) ? record : best,
      undefined,
    );
    // On a relay, only pongs taken on THAT relay count (and only this machine's): a Direct or other relay's round trip is another path.
    const onRelay = newest?.kind === 'relay' && newest.relay !== undefined;
    const fresh = (
      onRelay
        ? newest.answers.filter(answer => answer.relay === newest.relay)
        : records.flatMap(record => record.answers)
    )
      .filter(answer => answer.at <= now && now - answer.at <= RTT_STALE_MS)
      .sort((left, right) => left.at - right.at)
      .slice(-MEDIAN_SAMPLES);
    // Pings old enough to have been answered, against the answers to pings sent in that same stretch.
    const from = now - MISSED_WINDOW_MS;
    const until = now - MISSED_GRACE_MS;
    const sent = records.flatMap(record => record.pings).filter(at => at >= from && at <= until).length;
    const answered = records
      .flatMap(record => record.answers)
      .filter(answer => answer.at - answer.ms >= from && answer.at - answer.ms <= until).length;
    const bytes = this.#bytes(records, now);
    // The machine's leg is added only when it was measured on the very relay these pongs were, and only while fresh.
    const heard = onRelay ? newest.legs.get(newest.relay as string) : undefined;
    const leg = heard !== undefined && now - heard.at <= RELAY_LEG_STALE_MS ? heard : undefined;
    const ownNow = fresh.at(-1)?.ms;
    const ownMedian = median(fresh.map(answer => answer.ms));
    const summed = leg !== undefined && ownNow !== undefined && ownMedian !== undefined;
    return {
      carrier: newest?.kind,
      pingMs: summed ? ownNow + leg.nowMs : ownNow,
      medianMs: summed ? ownMedian + leg.medianMs : ownMedian,
      relayLegIncluded: summed,
      missedPercent: sent < MISSED_MIN_PINGS ? undefined : Math.round((Math.max(0, sent - answered) / sent) * 100),
      drops: outagesOf(drops.map(drop => drop.at)).length,
      inBytesPerSecond: bytes.inBytes / (THROUGHPUT_WINDOW_MS / 1_000),
      outBytesPerSecond: bytes.outBytes / (THROUGHPUT_WINDOW_MS / 1_000),
    };
  }

  #bytes(records: readonly Held[], now: number): { inBytes: number; outBytes: number } {
    let inBytes = 0;
    let outBytes = 0;
    for (const record of records)
      for (const [second, bucket] of record.traffic) {
        // A bucket counts while any part of its second is inside the window.
        if (second + 1_000 <= now - THROUGHPUT_WINDOW_MS || second > now) continue;
        inBytes += bucket.inBytes;
        outBytes += bucket.outBytes;
      }
    return { inBytes, outBytes };
  }

  #empty(): Held {
    return {
      kind: undefined,
      kindAt: 0,
      relay: undefined,
      pings: [],
      answers: [],
      legs: new Map(),
      traffic: new Map(),
    };
  }

  #record(daemonId: string, kind: ConnectionMethod['kind'], relay?: string): Held {
    const record = this.#records.get(daemonId) ?? this.#empty();
    record.kind = kind;
    record.relay = kind === 'relay' ? relay : undefined;
    record.kindAt = this.deps.now();
    this.#records.set(daemonId, record);
    return record;
  }

  /** Forgets whatever fell out of every window, so a long-open page holds a few minutes of numbers and no more. */
  #prune(record: Held): void {
    const now = this.deps.now();
    const keep = (at: number): boolean => now - at <= MISSED_WINDOW_MS;
    if (record.pings.length > 0 && !keep(record.pings[0] ?? now)) record.pings = record.pings.filter(keep);
    if (record.answers.length > 0 && !keep(record.answers[0]?.at ?? now))
      record.answers = record.answers.filter(answer => keep(answer.at));
    for (const second of record.traffic.keys())
      if (now - second > THROUGHPUT_WINDOW_MS + 1_000) record.traffic.delete(second);
  }

  /** Forgets one machine: it was unpaired. */
  clearDaemon(daemonId: string): void {
    this.#records.delete(daemonId);
  }
}

/* ---------- what a person reads ---------------------------------------------------------------------------- */

/** "42 ms", or "—" while there is no figure. */
export const pingWords = (ms: number | undefined): string => (ms === undefined ? '—' : `${String(Math.round(ms))} ms`);

/** "3%", or "—" while there are too few pings to say. */
export const percentWords = (percent: number | undefined): string =>
  percent === undefined ? '—' : `${String(percent)}%`;

/** "0 B/s", "812 B/s", "12.4 KB/s", "1.3 MB/s". */
export const rateWords = (bytesPerSecond: number): string => {
  if (bytesPerSecond < 1_000) return `${String(Math.round(bytesPerSecond))} B/s`;
  if (bytesPerSecond < 1_000_000) return `${(bytesPerSecond / 1_000).toFixed(1)} KB/s`;
  return `${(bytesPerSecond / 1_000_000).toFixed(1)} MB/s`;
};
