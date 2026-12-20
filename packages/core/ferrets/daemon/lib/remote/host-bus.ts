/**
 * THE DAEMON'S SPEECH TO A LINKED TAIL HOST (FT-24 part a): the three things it asks of `tails@<hostId>` and how each answer
 * is read. Every answer is parsed, never trusted (the host is another machine), and a refusal, a drop or a method the host does
 * not serve comes back as a sentence, never a thrown bus error.
 *
 *   - `send`    hands the host one attempt (`tails.send`); a host that does not take it rejects with its reason, so link-state's
 *               ledger settles the attempt (`unknown`: bytes may have left).
 *   - `returned` asks what the host holds now (`tails.resume`): its boot and the newest version of every ferret it tails.
 *   - `control` asks it to stop or restart one ferret (`tails.stop`, `tails.restart`).
 */
import type { BusRequestId } from '@ferretry/kernel/contract/bus';
import { z } from 'zod';
import {
  type HostControlAnswerWire,
  HostControlAnswerSchema,
  type DeliverRequest,
  type FerretId,
  type HostReturn,
  type HostRestartRequestWire,
  type HostStopRequestWire,
  type TailHostId,
} from '../../../contract/index.ts';
import { wireOfDeliver } from '../../../contract/tail/send-wire.ts';

/** The one call a host peer must offer: the bus peer's own `call`, with the answer typed as what it is, unparsed. */
export interface HostPeer {
  call(
    id: BusRequestId,
    method: string,
    body: unknown,
    options?: { readonly deadlineMs: number },
  ): Promise<{ readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: HostPeerError }>;
}
export interface HostPeerError {
  readonly code: string;
  readonly sentence: string;
  readonly reason?: string;
}

export interface HostBusDeps {
  /** The peer of `tails@<host>`, or nothing while no such host is linked. */
  readonly peerOf: (host: TailHostId) => HostPeer | undefined;
  readonly newId: () => BusRequestId;
}

/** What asking a host to stop or restart came to. */
export type ControlOutcome =
  | { readonly outcome: 'done' }
  | { readonly outcome: 'refused'; readonly reason: string }
  | { readonly outcome: 'unsupported' }
  | { readonly outcome: 'unreachable' };

export interface HostBus {
  send(host: TailHostId, ferretId: FerretId, request: DeliverRequest): Promise<void>;
  returned(host: TailHostId): Promise<HostReturn | undefined>;
  control(
    host: TailHostId,
    method: 'tails.stop' | 'tails.restart',
    body: HostStopRequestWire | HostRestartRequestWire,
  ): Promise<ControlOutcome>;
}

/** How long a return waits for the host's `tails.resume`. */
export const RETURN_DEADLINE_MS = 10_000;
const CONTROL_DEADLINE_MS = 30_000;

const ResumeSchema = z.object({
  boot: z.string().min(1).max(256),
  ferrets: z.array(
    z.object({
      ferretId: z.string().min(1).max(64),
      epoch: z.number().int().nonnegative(),
      seq: z.number().int().nonnegative(),
    }),
  ),
});

export function createHostBus(deps: HostBusDeps): HostBus {
  return {
    send: async (host, ferretId, request) => {
      const peer = deps.peerOf(host);
      if (peer === undefined) throw new Error('that machine is not linked');
      const answer = await peer.call(deps.newId(), 'tails.send', wireOfDeliver(ferretId, request));
      if (!answer.ok) throw new Error(answer.error.reason ?? answer.error.sentence);
    },
    returned: async host => {
      const answer = await deps.peerOf(host)?.call(deps.newId(), 'tails.resume', null, {
        deadlineMs: RETURN_DEADLINE_MS,
      });
      if (answer === undefined || !answer.ok) return undefined;
      const parsed = ResumeSchema.safeParse(answer.value);
      if (!parsed.success) return undefined;
      return {
        boot: parsed.data.boot,
        resume: parsed.data.ferrets.map(item => ({
          ferretId: item.ferretId as FerretId,
          version: { epoch: item.epoch, seq: item.seq },
        })),
      };
    },
    control: async (host, method, body) => {
      const peer = deps.peerOf(host);
      if (peer === undefined) return { outcome: 'unreachable' };
      const answer = await peer.call(deps.newId(), method, body, { deadlineMs: CONTROL_DEADLINE_MS });
      if (!answer.ok) {
        // A host that does not serve the method says `unknown-method`; one that closed or timed out is not there.
        if (answer.error.code === 'unknown-method') return { outcome: 'unsupported' };
        if (answer.error.code === 'refused')
          return { outcome: 'refused', reason: answer.error.reason ?? answer.error.sentence };
        return { outcome: 'unreachable' };
      }
      const parsed = HostControlAnswerSchema.safeParse(answer.value);
      if (!parsed.success)
        return { outcome: 'refused', reason: 'that machine answered in a way this daemon cannot read' };
      return outcomeOf(parsed.data);
    },
  };
}

const outcomeOf = (answer: HostControlAnswerWire): ControlOutcome =>
  answer.answer === 'done' ? { outcome: 'done' } : { outcome: 'refused', reason: answer.reason };
