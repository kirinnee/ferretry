/**
 * THE LIVE CONNECTION BLOCK: a few plain numbers about the link right now, on the machine's Connection card and in the
 * slow-connection popover. The model (`lib/connection-stats.ts`) owns what each number means and what it is honest about;
 * this only draws it, once a second, while it is on screen. It spends nothing on the link: it reads what the session and
 * the 5 s ping already measured, and — on WebRTC only — the browser's own counters for the path.
 *
 * Two columns of label-over-value, so it stays readable in the popover's 288 px and at a 390 px phone.
 */

import { useEffect, useState } from 'react';
import type { ConnectionMethod } from '../../lib/connection.ts';
import {
  type ConnectionStats,
  type ConnectionStatsLog,
  RELAY_LEG_REFRESH_MS,
  percentWords,
  pingWords,
  rateWords,
} from '../../lib/connection-stats.ts';

/** How often the figures are read again while the block is on screen. */
export const STATS_REFRESH_MS = 1_000;
/** How often the WebRTC path's own loss counters are read again. */
export const LOSS_REFRESH_MS = 5_000;

/** `setInterval`, injected so a suite needs no wall clock. */
export interface StatsClock {
  readonly every: (tick: () => void, milliseconds: number) => () => void;
}

const browserClock: StatsClock = {
  every: (tick, milliseconds) => {
    const handle = globalThis.setInterval(tick, milliseconds);
    return () => globalThis.clearInterval(handle);
  },
};

const CARRIER_WORDS: Readonly<Record<ConnectionMethod['kind'], string>> = {
  direct: 'Direct',
  webrtc: 'WebRTC',
  tunnel: 'Tunnel',
  relay: 'Relay',
};

/**
 * Said under a relay's ping (`docs/relay-protocol.md`, "What a relay ping measures"). The rendezvous's edge answers this
 * device's `fy-pong` itself, so alone it is only the time to Cloudflare; with the machine's own figure for its link to
 * Cloudflare added it is the whole path, said as two separate measurements.
 */
export const RELAY_PING_NOTE =
  'On the relay the ping is the time to Cloudflare’s edge, not all the way to the machine.';
export const RELAY_SUM_NOTE =
  'Relay: your link to Cloudflare plus the machine’s link to Cloudflare, measured separately.';

/** Said under the figures so "missed pings" is never read as packet loss. */
export const MISSED_PINGS_NOTE = 'Missed pings are pings that got no answer. A reliable link hides true packet loss.';

export interface ConnectionStatsBlockProps {
  readonly source: Pick<ConnectionStatsLog, 'read'> & Partial<Pick<ConnectionStatsLog, 'refreshRelayLeg'>>;
  /** One machine's figures; absent, the whole device's. */
  readonly daemon?: string;
  /** Reads the WebRTC path's own loss figure; asked only while the carrier is WebRTC. */
  readonly loss?: () => Promise<number | undefined>;
  readonly clock?: StatsClock;
}

function Stat({ id, label, children }: { readonly id: string; readonly label: string; readonly children: string }) {
  return (
    <div className="flex min-w-0 flex-col" data-stat={id}>
      <dt className="text-meta leading-base text-muted">{label}</dt>
      <dd className="m-0 text-cell font-semibold leading-base text-fg">{children}</dd>
    </div>
  );
}

export function ConnectionStatsBlock({ source, daemon, loss, clock = browserClock }: ConnectionStatsBlockProps) {
  const [stats, setStats] = useState<ConnectionStats>(() => source.read(daemon));
  const [lossPercent, setLossPercent] = useState<number | undefined>(undefined);
  useEffect(() => {
    setStats(source.read(daemon));
    return clock.every(() => setStats(source.read(daemon)), STATS_REFRESH_MS);
  }, [source, daemon, clock]);
  const peerToPeer = stats.carrier === 'webrtc' && loss !== undefined;
  const onRelay = stats.carrier === 'relay';
  // A relay figure that lacks the machine's leg is only the time to Cloudflare, and says so.
  const toEdge = onRelay && !stats.relayLegIncluded;
  // While a relay's figures are on screen, ask the machine for its own leg now and every few seconds.
  useEffect(() => {
    const refresh = source.refreshRelayLeg;
    if (!onRelay || refresh === undefined) return undefined;
    const read = (): void => void refresh.call(source, daemon);
    read();
    return clock.every(read, RELAY_LEG_REFRESH_MS);
  }, [onRelay, source, daemon, clock]);
  useEffect(() => {
    setLossPercent(undefined);
    if (!peerToPeer || loss === undefined) return undefined;
    let current = true;
    const read = (): void => {
      void loss().then(
        value => {
          if (current) setLossPercent(value);
        },
        () => undefined,
      );
    };
    read();
    const stop = clock.every(read, LOSS_REFRESH_MS);
    return () => {
      current = false;
      stop();
    };
  }, [peerToPeer, loss, clock]);
  return (
    <div className="mt-4" data-connection-stats="">
      <h4 className="m-0 text-cell font-semibold text-fg">Live connection</h4>
      <dl className="m-0 mt-2 grid max-w-md grid-cols-2 gap-x-4 gap-y-2">
        <Stat id="carrier" label="Carrier">
          {stats.carrier === undefined ? '—' : CARRIER_WORDS[stats.carrier]}
        </Stat>
        <Stat id="ping" label={toEdge ? 'Ping now (to Cloudflare)' : 'Ping now'}>
          {pingWords(stats.pingMs)}
        </Stat>
        <Stat id="median" label={toEdge ? 'Ping median (to Cloudflare)' : 'Ping median'}>
          {pingWords(stats.medianMs)}
        </Stat>
        <Stat id="missed" label="Missed pings">
          {percentWords(stats.missedPercent)}
        </Stat>
        {peerToPeer ? (
          <Stat id="loss" label="Packet loss (WebRTC)">
            {percentWords(lossPercent)}
          </Stat>
        ) : null}
        <Stat id="drops" label="Drops, last hour">
          {String(stats.drops)}
        </Stat>
        <Stat id="in" label="Receiving">
          {rateWords(stats.inBytesPerSecond)}
        </Stat>
        <Stat id="out" label="Sending">
          {rateWords(stats.outBytesPerSecond)}
        </Stat>
      </dl>
      <p className="mb-0 mt-2 text-meta leading-base text-muted">{MISSED_PINGS_NOTE}</p>
      {onRelay ? (
        <p className="mb-0 mt-1 text-meta leading-base text-muted">{toEdge ? RELAY_PING_NOTE : RELAY_SUM_NOTE}</p>
      ) : null}
    </div>
  );
}
