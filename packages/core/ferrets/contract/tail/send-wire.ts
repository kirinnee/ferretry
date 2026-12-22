import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import type { AttemptResult, AttemptSettled, ChannelKind, DeliverRequest, SendProof } from './send.ts';

/**
 * The Tail host's SEND on the process bus (FT-7b), as the daemon and Mailbox's attempt ledger (FT-13) read it. Plain JSON
 * shapes with a schema beside each, so a body that crosses the bus is parsed, never trusted. They live in the contract (and not
 * beside the host) because Mailbox may import only a core's contract.
 *
 *   - method `tails.send`  { ferretId, sendId, attempt, text } -> null   hands the host ONE attempt; the host's runtime delivers it
 *     and the answer is `null` once the host HAS it (durably queued), never once the channel settled it.
 *   - event  `tails.settled` { ferretId, sendId, n, result }              the channel's one answer for the attempt.
 *   - event  `tails.proof`   { ferretId, key, recordId, via }             a record of the harness proved a send.
 *   - event  `tails.deliver`   { ferretId, sendId, n, channel, text }      host -> daemon: the host's channel announces ONE attempt for the
 *     daemon to put on the channel (the outbox and the pane are the daemon's).
 *   - method `tails.delivered` { ferretId, sendId, n, channel, result } -> null   daemon -> host: the channel's one answer; the host
 *     settles the attempt on the FIRST matching answer and ignores a second or late one.
 *
 * Proof keys keep the lead's rules: a Claude CHANNEL send is proved by the wrapper's channel `send_id`, a TYPED send by the
 * Claude user-message uuid, Codex by the client message id (the turn id only for a message without one).
 * Cursors are position only.
 */

const CHANNELS = [
  'typed',
  'mcp-channel',
  'codex-queue',
  'app-server',
  'acp',
  'stream-json',
] as const satisfies readonly ChannelKind[];
const PHASES = ['prepared', 'handed', 'acked', 'refused', 'unknown', 'proven', 'unconfirmed'] as const;

const FerretNameSchema = z.string().min(1).max(64);
const SendIdSchema = z.string().min(1).max(128);

export const AttemptWireSchema = z.object({
  n: z.number().int().positive(),
  channel: z.enum(CHANNELS),
  key: z.string().min(1).max(512).optional(),
  phase: z.enum(PHASES),
  at: InstantSchema,
});

/** The most words one attempt may carry over the bus (the frame is 1 MiB; the rest is framing). */
export const SEND_TEXT_MAX_BYTES = 512 * 1024;

export const SendRequestSchema = z.object({
  ferretId: FerretNameSchema,
  sendId: SendIdSchema,
  attempt: AttemptWireSchema,
  text: z
    .string()
    .refine(text => new TextEncoder().encode(text).length <= SEND_TEXT_MAX_BYTES, 'the text is too large'),
});
export type SendRequestWire = z.infer<typeof SendRequestSchema>;

/** What one channel says about one attempt, as it crosses the bus. */
export const AttemptResultSchema = z.discriminatedUnion('result', [
  z.object({ result: z.literal('acked'), key: z.string().min(1).max(512).optional() }),
  z.object({ result: z.literal('refused'), reason: z.string().max(512) }),
  z.object({ result: z.literal('unknown'), reason: z.string().max(512), key: z.string().min(1).max(512).optional() }),
]);

export const SettledEventSchema = z.object({
  ferretId: FerretNameSchema,
  sendId: SendIdSchema,
  n: z.number().int().positive(),
  result: AttemptResultSchema,
});
export type SettledEventWire = z.infer<typeof SettledEventSchema>;

/** The host announces one attempt for the daemon's channel to carry (an event, so no bus deadline is the clock for typing). */
export const DeliverEventSchema = z.object({
  ferretId: FerretNameSchema,
  sendId: SendIdSchema,
  n: z.number().int().positive(),
  channel: z.enum(CHANNELS),
  text: z.string(),
});
export type DeliverEventWire = z.infer<typeof DeliverEventSchema>;

/** The daemon's answer for that attempt: what the channel made of it. */
export const DeliveredSchema = z.object({
  ferretId: FerretNameSchema,
  sendId: SendIdSchema,
  n: z.number().int().positive(),
  channel: z.enum(CHANNELS),
  result: AttemptResultSchema,
});
export type DeliveredWire = z.infer<typeof DeliveredSchema>;

/** The longest record id a wire accepts: a row or a proof whose id is longer would never reach a chat. One fact, used by every schema below and by the runtime's id boundary. */
export const RECORD_ID_MAX = 512;

export const ProofEventSchema = z.object({
  ferretId: FerretNameSchema,
  key: z.string().min(1).max(512),
  recordId: z.string().min(1).max(RECORD_ID_MAX),
  via: z.enum(['transcript', 'protocol-echo']),
});
export type ProofEventWire = z.infer<typeof ProofEventSchema>;

/** The methods and events the send adds to the host's bus API (`TailsApi` joins these to its own). */
export interface TailsSendApi {
  readonly methods: {
    readonly 'tails.send': { readonly request: SendRequestWire; readonly response: null; readonly effect: 'none' };
    readonly 'tails.delivered': { readonly request: DeliveredWire; readonly response: null; readonly effect: 'none' };
  };
  readonly events: {
    readonly 'tails.settled': SettledEventWire;
    readonly 'tails.proof': ProofEventWire;
    readonly 'tails.deliver': DeliverEventWire;
  };
}

/** A delivery request as the host receives it. */
export const deliverOf = (wire: SendRequestWire): DeliverRequest => ({
  sendId: wire.sendId,
  attempt: wire.attempt as DeliverRequest['attempt'],
  text: wire.text,
});

/** A delivery request as it crosses the bus. */
export const wireOfDeliver = (ferretId: string, request: DeliverRequest): SendRequestWire => ({
  ferretId,
  sendId: request.sendId,
  attempt: request.attempt as SendRequestWire['attempt'],
  text: request.text,
});

export const settledOf = (wire: SettledEventWire): AttemptSettled => ({
  sendId: wire.sendId,
  n: wire.n,
  result: wire.result satisfies AttemptResult,
});

export const wireOfSettled = (ferretId: string, settled: AttemptSettled): SettledEventWire => ({
  ferretId,
  sendId: settled.sendId,
  n: settled.n,
  result: settled.result,
});

export const proofOf = (wire: ProofEventWire): SendProof => ({ key: wire.key, recordId: wire.recordId, via: wire.via });

export const wireOfProof = (ferretId: string, proof: SendProof): ProofEventWire => ({ ferretId, ...proof });
