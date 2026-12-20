import { z } from 'zod';

/**
 * The Tail host's CONTROL on the process bus (FT-24 part a), as the daemon reads it: what the daemon asks of a linked host
 * about a ferret that lives on that host's machine.
 *
 *   - method `tails.stop`    { ferretId, how } -> answer   stops the ferret's harness on the host's machine.
 *   - method `tails.restart` { ferretId }      -> answer   starts it again there, on the logins that live there.
 *
 * The answer is a value: `done`, or `refused` with the host's own sentence. A host that does not serve a method answers the
 * bus's `unknown-method`, which the daemon reads as "that machine cannot do it yet" (the host half is part b).
 */
const FerretNameSchema = z.string().min(1).max(64);

export const HostStopRequestSchema = z.object({ ferretId: FerretNameSchema, how: z.enum(['polite', 'now']) });
export type HostStopRequestWire = z.infer<typeof HostStopRequestSchema>;

export const HostRestartRequestSchema = z.object({ ferretId: FerretNameSchema });
export type HostRestartRequestWire = z.infer<typeof HostRestartRequestSchema>;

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
    readonly 'tails.restart': {
      readonly request: HostRestartRequestWire;
      readonly response: HostControlAnswerWire;
      readonly effect: 'none';
    };
  };
}
