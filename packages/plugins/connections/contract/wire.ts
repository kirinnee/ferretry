/**
 * Connections' wire (§2.1), copied field for field from today's `packages/protocol/src/lib/{carriers,tunnel,webrtc,
 * address}.ts` and the carrier entries of `daemon/src/lib/runtime/{carriers,config}.ts`. Carriers move sealed bytes
 * only: nothing here opens, seals or proves a session (that is the kernel's session layer).
 */
import { z } from 'zod';

// ─── addresses ────────────────────────────────────────────────────────────────────────────────────────────────────

const LOOPBACK_IPV4_BLOCK = /^127(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/u;
const IPV6_GROUP = /^[0-9a-f]{1,4}$/u;
const IPV6_GROUP_COUNT = 8;

function bareHost(host: string): string {
  const lowered = host.trim().toLowerCase();
  return lowered.startsWith('[') && lowered.endsWith(']') ? lowered.slice(1, -1) : lowered;
}

function ipv6GroupsOf(half: string): readonly number[] | undefined {
  if (half === '') return [];
  const groups = half.split(':').map(group => (IPV6_GROUP.test(group) ? Number.parseInt(group, 16) : Number.NaN));
  return groups.some(Number.isNaN) ? undefined : groups;
}

function ipv6Groups(host: string): readonly number[] | undefined {
  if (!host.includes(':')) return undefined;
  const halves = host.split('::');
  if (halves.length > 2) return undefined;
  const head = ipv6GroupsOf(halves[0] ?? '');
  const tail = ipv6GroupsOf(halves[1] ?? '');
  if (head === undefined || tail === undefined) return undefined;
  if (halves.length === 1) return head.length === IPV6_GROUP_COUNT ? head : undefined;
  const elided = IPV6_GROUP_COUNT - head.length - tail.length;
  return elided < 1 ? undefined : [...head, ...new Array<number>(elided).fill(0), ...tail];
}

/** Whether a host names this computer itself. Used to judge an ADDRESS, never to decide how a call arrived. */
export function isLoopbackHost(host: string): boolean {
  const bare = bareHost(host);
  if (bare === 'localhost' || bare.endsWith('.localhost')) return true;
  if (LOOPBACK_IPV4_BLOCK.test(bare)) return true;
  const groups = ipv6Groups(bare);
  if (groups === undefined) return false;
  return groups.every((group, index) => group === (index === IPV6_GROUP_COUNT - 1 ? 1 : 0));
}

/** A rendezvous endpoint: insecure only on the two hosts the published browser CSP admits. */
export const SocketEndpointSchema = z
  .string()
  .max(2048)
  .transform((value, context) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      context.addIssue({ code: 'custom', message: 'endpoint is not a URL' });
      return z.NEVER;
    }
    const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    const secure = url.protocol === 'https:' || url.protocol === 'wss:';
    const insecure = url.protocol === 'http:' || url.protocol === 'ws:';
    if (!secure && !(insecure && loopback)) {
      context.addIssue({
        code: 'custom',
        message: 'endpoint must be wss/https, or ws/http on localhost or the loopback address',
      });
      return z.NEVER;
    }
    if (url.search !== '' || url.hash !== '') {
      context.addIssue({ code: 'custom', message: 'endpoint carries a query or fragment' });
      return z.NEVER;
    }
    return url.toString().replace(/\/$/u, '');
  });

/** A direct daemon address: an http(s) origin with no credentials, path, query or fragment. */
export const DaemonOriginSchema = z
  .string()
  .max(2048)
  .transform((value, context) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      context.addIssue({ code: 'custom', message: 'daemon address is not a URL' });
      return z.NEVER;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      context.addIssue({ code: 'custom', message: 'daemon address must use http or https' });
      return z.NEVER;
    }
    if (url.username !== '' || url.password !== '') {
      context.addIssue({ code: 'custom', message: 'daemon address may not carry credentials' });
      return z.NEVER;
    }
    if (url.search !== '' || url.hash !== '' || url.pathname !== '/') {
      context.addIssue({
        code: 'custom',
        message: 'daemon address must be an origin without a path, query or fragment',
      });
      return z.NEVER;
    }
    return url.origin;
  });

/** A tunnel address: a bare https origin that is not this computer. */
export const TunnelOriginSchema = z
  .string()
  .max(2048)
  .transform((value, context) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      context.addIssue({ code: 'custom', message: 'tunnel address is not a URL' });
      return z.NEVER;
    }
    if (url.protocol !== 'https:') {
      context.addIssue({ code: 'custom', message: 'tunnel address must use https' });
      return z.NEVER;
    }
    if (isLoopbackHost(url.hostname)) {
      context.addIssue({ code: 'custom', message: 'tunnel address may not be a loopback host' });
      return z.NEVER;
    }
    if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '' || url.pathname !== '/') {
      context.addIssue({ code: 'custom', message: 'tunnel address must be a bare https origin' });
      return z.NEVER;
    }
    return url.origin;
  });

// ─── published carriers (`GET /v1/carriers`) ───────────────────────────────────────────────────────────────────────

export const CARRIER_KINDS = ['direct', 'relay', 'tunnel', 'webrtc'] as const;
export const CarrierKindSchema = z.enum(CARRIER_KINDS);
export type CarrierKind = z.infer<typeof CarrierKindSchema>;

export const MAX_PUBLISHED_CARRIERS = 8;

/**
 * WHY a daemon dials no relay, said with its `relay-off` entry (docs/relay-protocol.md §13):
 *
 * - `owner-off`: the operator wrote `enabled: false` on a relay entry. Nothing failed, so a device shows no warning.
 * - `operator-disabled`: Ferretry switched its own hosted relay off. The relay is gone for everyone, so a device says so.
 * - `discovery-failed`: the daemon is configured to ask the hosted directory and could not read it, while another relay
 *   entry is switched off. The relay is wanted and absent, so a device says the directory could not be read.
 *
 * A reason this reader does not know reads as no reason (`.catch`), and no reason means "show the warning": a newer
 * daemon's new reason can never hide one.
 */
export const RELAY_OFF_REASONS = ['owner-off', 'operator-disabled', 'discovery-failed'] as const;
export type RelayOffReason = (typeof RELAY_OFF_REASONS)[number];
export const RelayOffReasonSchema = z.enum(RELAY_OFF_REASONS).optional().catch(undefined).optional();

/** One way a device may dial this daemon. WebRTC is not published: it is signalled inside a session. */
export const PublishedCarrierSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('direct'), url: DaemonOriginSchema }),
  z.strictObject({
    kind: z.literal('relay'),
    url: SocketEndpointSchema,
    /**
     * Present only on a relay the operator WROTE in this daemon's own carriers list. A discovered relay carries no
     * claim: absence means "this daemon cannot say whose it is", which a device must read as unknown, never as its
     * own. It is a daemon's self-report (a device cannot check it), so it picks only the wording of a disclosure.
     */
    source: z.literal('configured').optional(),
  }),
  z.strictObject({ kind: z.literal('tunnel'), url: TunnelOriginSchema }),
  /**
   * The daemon's own word that it dials NO relay because the relay is switched off (its own block with `enabled:
   * false`, or Ferretry's hosted relay disabled). It is not an address and is never dialled. Absence of any relay entry
   * means only "this daemon published none", which an older daemon also does, so a device keeps trying the hosted
   * relay it discovered for itself; THIS entry is what tells it to stop.
   *
   * `reason` says WHY, so a device blames the right thing (see {@link RelayOffReasonSchema}). It is optional on the
   * wire: an older daemon publishes none, and a reason a reader does not know reads as none, so neither hides a warning.
   */
  z.strictObject({ kind: z.literal('relay-off'), reason: RelayOffReasonSchema }),
]);
export type PublishedCarrier = z.infer<typeof PublishedCarrierSchema>;

export const PublishedCarriersSchema = z.array(PublishedCarrierSchema).max(MAX_PUBLISHED_CARRIERS).readonly();
export type PublishedCarriers = z.infer<typeof PublishedCarriersSchema>;

/**
 * The daemon's OWN round trip to one rendezvous's edge, in milliseconds (`docs/relay-protocol.md`, "What a relay ping
 * measures"): its `fy-ping` timed against the auto-responder's `fy-pong`, newest and rolling median, FOR THE RELAY NAMED
 * BY `url` (the same address that relay is published under). Added to a device's own ping on that same relay it is the
 * whole phone → rendezvous → daemon path; a device never adds it to a ping taken on another path. Absent from an older
 * daemon, and while no relay socket carries or no answer is fresh: a device then keeps the figure labelled "to Cloudflare".
 */
export const RelayLegSchema = z.strictObject({
  url: SocketEndpointSchema,
  nowMs: z.number().finite().nonnegative(),
  medianMs: z.number().finite().nonnegative(),
});
export type RelayLeg = z.infer<typeof RelayLegSchema>;

export const CarriersViewSchema = z.strictObject({
  carriers: PublishedCarriersSchema,
  relayLegs: z.array(RelayLegSchema).max(MAX_PUBLISHED_CARRIERS).readonly().optional(),
});
export type CarriersView = z.infer<typeof CarriersViewSchema>;

// ─── tunnel (`GET|PUT /v1/tunnel`) ────────────────────────────────────────────────────────────────────────────────

export const TunnelStateSchema = z.enum(['off', 'unavailable', 'provisioning', 'connecting', 'up']);
export type TunnelState = z.infer<typeof TunnelStateSchema>;

export const TunnelStatusViewSchema = z.strictObject({
  enabled: z.boolean(),
  explicit: z.boolean(),
  state: TunnelStateSchema,
  tunnelUrl: z.string().nullable(),
  sentence: z.string(),
});
export type TunnelStatusView = z.infer<typeof TunnelStatusViewSchema>;

/**
 * `PUT /v1/tunnel` answers **202** with this when the change loosens how the machine is reached and so waits for the
 * owner's confirmation: `held` is the kernel's own sentences, and `view` is the tunnel as it still is (nothing changed).
 * A change that took effect answers 200 with the bare view, as before.
 */
export const TunnelHeldAnswerSchema = z.strictObject({
  held: z.array(z.string()),
  view: TunnelStatusViewSchema,
});
export type TunnelHeldAnswer = z.infer<typeof TunnelHeldAnswerSchema>;

export const TunnelChangeSchema = z.strictObject({ enabled: z.boolean() });
export type TunnelChange = z.infer<typeof TunnelChangeSchema>;

// ─── WebRTC (`POST /v1/webrtc/offer`, sealed inside a session) ────────────────────────────────────────────────────

export const MAX_WEBRTC_SDP_BYTES = 32 * 1024;
export const WEBRTC_GATHER_CAP_MS = 3_000;
export const WEBRTC_CONNECT_DEADLINE_MS = 8_000;
export const DEFAULT_WEBRTC_ICE_SERVERS: readonly string[] = ['stun:stun.cloudflare.com:3478'];

const SdpSchema = z
  .string()
  .min(1)
  .refine(sdp => new TextEncoder().encode(sdp).byteLength <= MAX_WEBRTC_SDP_BYTES, {
    message: `an SDP is at most ${MAX_WEBRTC_SDP_BYTES} bytes`,
  });

export const WebRtcOfferRequestSchema = z.strictObject({ sdp: SdpSchema });
export type WebRtcOfferRequest = z.infer<typeof WebRtcOfferRequestSchema>;
export const WebRtcOfferAnswerSchema = z.strictObject({ sdp: SdpSchema });
export type WebRtcOfferAnswer = z.infer<typeof WebRtcOfferAnswerSchema>;

export const WEBRTC_REFUSAL_CODES = [
  'webrtc_disabled',
  'webrtc_unavailable',
  'webrtc_busy',
  'webrtc_offer_invalid',
] as const;
export type WebRtcRefusalCode = (typeof WEBRTC_REFUSAL_CODES)[number];

// ─── config/connections.yaml ──────────────────────────────────────────────────────────────────────────────────────

const ReconnectSecondsSchema = z.number().int().positive().max(3_600).default(5);

const RelayEntrySchema = z.union([
  z.strictObject({
    source: z.literal('discovery'),
    enabled: z.boolean().default(true),
    reconnectSeconds: ReconnectSecondsSchema,
  }),
  z.strictObject({
    url: SocketEndpointSchema,
    enabled: z.boolean().default(true),
    reconnectSeconds: ReconnectSecondsSchema,
  }),
]);

/** Today's ordered rendezvous set, bounded before boot and never silently truncated or deduplicated. */
export const RelayEntriesSchema = z
  .array(RelayEntrySchema)
  .max(4)
  .readonly()
  .superRefine((relays, context) => {
    const addresses = new Set<string>();
    for (const [index, relay] of relays.entries()) {
      const address = 'url' in relay ? relay.url : 'discovery';
      if (addresses.has(address))
        context.addIssue({ code: 'custom', path: [index], message: 'this rendezvous is already declared' });
      addresses.add(address);
    }
  });

/** One block per carrier; the relay block is an ordered list. An explicit list wins over discovery. */
export const ConnectionsConfigSchema = z.strictObject({
  direct: z
    .strictObject({
      host: z.string().trim().min(1).max(255),
      port: z.number().int().min(0).max(65_535).optional(),
    })
    .optional(),
  relay: RelayEntriesSchema.optional(),
  tunnel: z.strictObject({ enabled: z.boolean().default(false) }).optional(),
  webrtc: z
    .strictObject({
      enabled: z.boolean().default(true),
      iceServers: z
        .array(
          z
            .string()
            .trim()
            .max(256)
            .regex(/^stuns?:[^\s/?#@]+$/u, 'an ICE server here is a stun: or stuns: address, host and optional port'),
        )
        .max(4)
        .readonly()
        .default(DEFAULT_WEBRTC_ICE_SERVERS),
    })
    .optional(),
});
export type ConnectionsConfig = z.infer<typeof ConnectionsConfigSchema>;

/** Turning a carrier on, or pointing the relay somewhere else, widens how this daemon is reached. */
export function connectionsLoosens(before: ConnectionsConfig | undefined, after: ConnectionsConfig): readonly string[] {
  const widened: string[] = [];
  const on = (entry: { readonly enabled?: boolean } | undefined, fallback: boolean) => entry?.enabled ?? fallback;
  const relayOn = (relays: ConnectionsConfig['relay']) =>
    relays === undefined || relays.length === 0 || relays.some(entry => entry.enabled);
  if (relayOn(after.relay) && !relayOn(before?.relay)) widened.push('the relay is turned on');
  if (after.relay?.some(entry => 'url' in entry) && JSON.stringify(after.relay) !== JSON.stringify(before?.relay))
    widened.push('the relay points at a different rendezvous');
  if (on(after.tunnel, false) && !on(before?.tunnel, false)) widened.push('the tunnel is turned on');
  if (on(after.webrtc, true) && !on(before?.webrtc, true)) widened.push('WebRTC is turned on');
  if (after.direct !== undefined && JSON.stringify(after.direct) !== JSON.stringify(before?.direct))
    widened.push('the direct listener binds a different address');
  return widened;
}

// ─── liveness cadence ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * How often each end pings a relay socket, and how long a ping may go unanswered before the socket is dead: ONE
 * source for the daemon's carrier and the app's carrier (docs/relay-protocol.md §8). The ping is the text `fy-ping`,
 * which the edge answers without waking the Durable Object, so five seconds costs the deployment nothing — and a
 * flow the path has reset is found within `INTERVAL + DEADLINE` (10 s) instead of most of a minute.
 */
export const RELAY_KEEPALIVE_INTERVAL_MS = 5_000;
export const RELAY_KEEPALIVE_DEADLINE_MS = 5_000;
/**
 * How long the daemon goes without hearing `held` before it asks the rendezvous ITSELF whether it still holds the
 * claim (`probe`, §5).
 *
 * NOT ON EVERY KEEPALIVE. A ping is answered by the edge and costs nothing; a `probe` is a binary frame, and every
 * binary frame wakes the Durable Object — a probe every twenty seconds with the rendezvous's own sweep kept an idle
 * rendezvous awake, and billed, around the clock. A current rendezvous sends `held` unasked on each sweep (every four
 * minutes), so against one the daemon never probes; against an older one it probes once per this interval. Five
 * minutes, because the rendezvous also repairs a lost claim on its own whenever anything arrives (§9): the probe is
 * only the backstop.
 */
export const RELAY_CLAIM_PROBE_INTERVAL_MS = 300_000;
/** How long the rendezvous gets to answer a claim probe (an object that was asleep must wake first). */
export const RELAY_CLAIM_PROBE_DEADLINE_MS = 10_000;
