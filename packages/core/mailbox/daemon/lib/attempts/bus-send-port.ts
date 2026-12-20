import type {
  AttemptResult,
  AttemptSettled,
  DeliverRequest,
  SendPort,
  SendProof,
} from '@ferretry/core-ferrets/contract';
import { z } from 'zod';

/**
 * The Send port over the process bus (FT-13): what the ledger calls to hand an attempt to a ferret's tail in the Tail host,
 * and how the host's answers come back. The host's side is the `tails.send` method and the `tails.settled` and `tails.proof`
 * events; this file speaks only the SHAPE of them, through the small {@link SendBus}, so the Mailbox imports nothing of the
 * Tail host. Every event body is parsed here: nothing typed is trusted because it arrived.
 */

/** What the bus answered: the one thing the port reads of it is whether the host took the attempt. */
export type SendBusAnswer = { readonly ok: true } | { readonly ok: false };

/** The bus peer, as far as this port needs it. The daemon hands in its `tails` peer, which has this shape. */
export interface SendBus {
  /** One call; the same `id` asked twice is answered once (the bus's own repeat rule), so a retried hand-over is not two. */
  send(id: string, body: SendWireRequest): Promise<SendBusAnswer>;
  onSettled(listener: (body: unknown) => void): () => void;
  onProof(listener: (body: unknown) => void): () => void;
}

export interface SendWireRequest {
  readonly ferretId: string;
  readonly sendId: string;
  readonly attempt: DeliverRequest['attempt'];
  readonly text: string;
}

const ResultSchema: z.ZodType<AttemptResult> = z.discriminatedUnion('result', [
  z.object({ result: z.literal('acked'), key: z.string().min(1).max(512).optional() }),
  z.object({ result: z.literal('refused'), reason: z.string().max(512) }),
  z.object({ result: z.literal('unknown'), reason: z.string().max(512), key: z.string().min(1).max(512).optional() }),
]);
const SettledSchema = z.object({
  ferretId: z.string().min(1),
  sendId: z.string().min(1),
  n: z.number().int().positive(),
  result: ResultSchema,
});
const ProofSchema = z.object({
  ferretId: z.string().min(1),
  key: z.string().min(1).max(512),
  recordId: z.string().min(1).max(512),
  via: z.enum(['transcript', 'protocol-echo']),
});

const HAND_OVER_FAILED = 'the Tail host did not take the attempt';

/** One ferret's Send port: its own calls out, and only its own ferret's answers back. */
export function busSendPort(bus: SendBus, ferretId: string): SendPort {
  return {
    deliver: async request => {
      const answer = await bus.send(`${request.sendId}#${request.attempt.n}`, {
        ferretId,
        sendId: request.sendId,
        attempt: request.attempt,
        text: request.text,
      });
      // Not taken: the ledger cannot tell whether a byte left, so it looks for evidence (S-6) rather than guess.
      if (!answer.ok) throw new Error(HAND_OVER_FAILED);
    },
    onSettled: listener =>
      bus.onSettled(body => {
        const parsed = SettledSchema.safeParse(body);
        if (!parsed.success || parsed.data.ferretId !== ferretId) return;
        const { sendId, n, result } = parsed.data;
        listener({ sendId, n, result } satisfies AttemptSettled);
      }),
    onProof: listener =>
      bus.onProof(body => {
        const parsed = ProofSchema.safeParse(body);
        if (!parsed.success || parsed.data.ferretId !== ferretId) return;
        const { key, recordId, via } = parsed.data;
        listener({ key, recordId, via } satisfies SendProof);
      }),
  };
}
