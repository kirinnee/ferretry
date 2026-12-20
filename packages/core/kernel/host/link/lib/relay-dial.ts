/**
 * THE RELAY AS A HOST LINK'S SECOND CARRIER (docs/relay-protocol.md §18), tried after direct. Where the rendezvous is comes
 * from the owner's `--relay`, or else from the hosted directory, asked again at every dial: its operator can move or switch off
 * the relay between two of them. No relay address is compiled in. Nothing here reaches the network: the socket is `connect`'s and
 * the directory is handed in.
 */
import type { LinkRelayDirectory } from '../../../contract/host-link.ts';
import type { CarrierEnd, ClientCarrier } from '../../session/client/lib/client.ts';
import { SESSION_CLOSE_CODES } from '../../session/wire/index.ts';
import type { LinkDial } from './host-link.ts';

/**
 * How long the relay is left alone after it said no for a reason redialling cannot change soon: switched off, or a connection
 * or byte ceiling (§13). Direct is still tried at every walk.
 */
export const RELAY_REFUSED_HOLD_MS = 5 * 60_000;

const HELD: ReadonlySet<number> = new Set([
  SESSION_CLOSE_CODES.hostedDisabled,
  SESSION_CLOSE_CODES.hostedCapacity,
  SESSION_CLOSE_CODES.hostedBandwidth,
]);

const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/u;

/** A relay address a host may dial: secure anywhere, plaintext only against loopback, and nothing but an address. */
export function relayAddress(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  const secure = url.protocol === 'https:' || url.protocol === 'wss:';
  const plain = url.protocol === 'http:' || url.protocol === 'ws:';
  if (!secure && !(plain && LOOPBACK.test(url.hostname))) return undefined;
  return url.search === '' && url.hash === '' && url.username === '' && url.password === ''
    ? url.toString()
    : undefined;
}

/** Host names that only mean something on a local network. */
const LOCAL_NAMES = /(^|\.)(localhost|local|internal)$/u;

/**
 * An address the DIRECTORY gave, not the owner: TLS to a public host name only, never plaintext, an IP literal or a local
 * name. Declared gap: the name is not resolved here, so a public name that points inside is dialled; TLS still has to prove
 * the name, and the advertisement is Ferretry's own.
 */
function advertisedAddress(value: string): string | undefined {
  const address = relayAddress(value);
  if (address === undefined) return undefined;
  const url = new URL(address);
  const host = url.hostname.replace(/\.$/u, '');
  const secure = url.protocol === 'https:' || url.protocol === 'wss:';
  // A URL's host is already normalised: every spelling of an IPv4 address is dotted digits, an IPv6 one is bracketed.
  const named = host.includes('.') && !host.startsWith('[') && !/^[\d.]+$/u.test(host);
  return secure && named && !LOCAL_NAMES.test(host) ? address : undefined;
}

/** A rendezvous's own words, on one bounded line: a log line must not be forgeable or made to read backwards. */
const printable = (value: string): string => value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').slice(0, 200);

function refusalSentence(end: CarrierEnd): string {
  if (end.code === SESSION_CLOSE_CODES.daemonAbsent) return 'relay: the daemon is not on this relay right now';
  return `relay: it closed the connection (${String(end.code)} ${printable(end.reason)})`;
}

export interface RelayDialOptions {
  readonly daemonId: string;
  /** The owner's own rendezvous (`--relay`). When named, the directory is never asked. */
  readonly explicit?: string | undefined;
  readonly directory?: LinkRelayDirectory | undefined;
  readonly connect: (
    address: string,
    daemonId: string,
    signal: AbortSignal | undefined,
    ended: (end: CarrierEnd) => void,
  ) => Promise<ClientCarrier | undefined>;
  readonly nowMs: () => number;
}

const UNANSWERED = 'relay: it did not answer in time';

export function relayDial(options: RelayDialOptions): LinkDial {
  let why: string | undefined;
  let held: { readonly until: number; readonly why: string } | undefined;
  const ended = (end: CarrierEnd): void => {
    why = refusalSentence(end);
    if (HELD.has(end.code)) held = { until: options.nowMs() + RELAY_REFUSED_HOLD_MS, why };
  };
  const address = async (signal: AbortSignal | undefined): Promise<string | undefined> => {
    if (options.explicit !== undefined) return relayAddress(options.explicit);
    if (options.directory === undefined) {
      why = 'relay: this build has no relay directory to ask; name your own with --relay';
      return undefined;
    }
    const read = await options.directory(signal);
    if (read.kind === 'none') {
      why = `relay: ${read.sentence}`;
      return undefined;
    }
    const found = advertisedAddress(read.relayUrl);
    if (found === undefined) why = 'relay: the advertised relay address is not one this machine may dial';
    return found;
  };
  return {
    carrier: 'relay',
    why: () => why,
    dial: async signal => {
      if (held !== undefined && options.nowMs() < held.until) {
        why = held.why;
        return undefined;
      }
      // Said when the walk's deadline cuts this dial short; every other ending writes over it.
      why = UNANSWERED;
      const found = await address(signal);
      if (found === undefined || signal?.aborted) return undefined;
      // An end this walk caused itself (its deadline, a stop) is not something the relay said.
      const carrier = await options.connect(found, options.daemonId, signal, end => {
        if (!signal?.aborted) ended(end);
      });
      if (carrier !== undefined) why = undefined;
      else if (why === UNANSWERED && !signal?.aborted) why = 'relay: it could not be reached';
      return carrier;
    },
  };
}
