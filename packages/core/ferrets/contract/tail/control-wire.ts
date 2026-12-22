import { z } from 'zod';
import { LEDGER_ID } from './start-wire.ts';

/**
 * The Tail host's CONTROL on the process bus (FT-24), as the daemon reads it: what the daemon asks of a linked host about a
 * ferret that lives on that host's machine.
 *
 *   - method `tails.stop` { ferretId, how, ledger, launch } -> answer   stops the ferret's harness on the host's machine.
 *
 * The answer is a value: `done`, or `refused` with the host's own sentence. A host that does not serve the method answers
 * the bus's `unknown-method`, which the daemon reads as "that machine cannot do it". Restarting a ferret there is not built.
 */
const FerretNameSchema = z.string().min(1).max(64);

/**
 * `ledger` and `launch` are what the daemon's record says it started: the host stops that launch of that ferret on that
 * ledger and nothing else (a host whose records were replaced, or that holds another launch, refuses).
 */
export const HostStopRequestSchema = z.object({
  ferretId: FerretNameSchema,
  how: z.enum(['polite', 'now']),
  ledger: LEDGER_ID,
  launch: z.number().int().min(1).max(2_147_483_647),
});
export type HostStopRequestWire = z.infer<typeof HostStopRequestSchema>;

export const HostControlAnswerSchema = z.discriminatedUnion('answer', [
  z.object({ answer: z.literal('done') }),
  z.object({ answer: z.literal('refused'), reason: z.string().max(512) }),
]);
export type HostControlAnswerWire = z.infer<typeof HostControlAnswerSchema>;

/** The methods the control adds to a linked host's bus API. */
export interface TailsHostControlApi {
  readonly methods: {
    readonly 'tails.stop': {
      readonly request: HostStopRequestWire;
      readonly response: HostControlAnswerWire;
      readonly effect: 'none';
    };
  };
}
