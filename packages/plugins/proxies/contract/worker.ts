import { z } from 'zod';
import { auditKind } from '@ferretry/core-gate/contract';
import { proxyUrlProblem } from './wire.ts';

/**
 * THE WORKER COMMAND: the one text the daemon sends a worker machine to switch its proxy on (docs/proxies.md, "Worker machines").
 * It is the `launch` of a `proxy` channel (`@ferretry/plugin-remotes/contract`): the worker holds the switch for as long as that
 * channel is open and drops it when the channel closes or the link ends, so the daemon turning the switch off is closing one channel.
 *
 * `on` carries the proxy's address, what to do when it is down and, when the proxy signs in, the sign-in itself: a COPY of a secret
 * on another machine, so it goes only to a worker named by its device id, inside the end-to-end encrypted session, after
 * {@link WORKER_SWITCH_SENT} is written. The worker keeps it in memory and never writes it anywhere.
 *
 * `blocked` is the switch when the daemon WANTS the proxy used but cannot hand this machine what it needs (a secret is missing, the
 * record of sending it cannot be written): the worker then refuses every browser launch of its own with that sentence, so a
 * proxy that cannot be applied never turns into direct traffic.
 *
 * `scope` is what an `on` switch covers on that machine. v1 covers the browser profiles the daemon starts there and accepts nothing
 * else: whole-machine enforcement is parked for the owner's root step (docs/proxies.md), and would be one more word here.
 */
export const WORKER_SWITCH_VERSION = 2;
export const WORKER_SWITCH_SCOPES = ['browsers'] as const;

const Name = z.string().min(1).max(32);
const Common = {
  v: z.literal(WORKER_SWITCH_VERSION),
  generation: z.number().int().nonnegative(),
  scope: z.array(z.enum(WORKER_SWITCH_SCOPES)).min(1).max(WORKER_SWITCH_SCOPES.length),
};

export const WorkerSwitchSchema = z.discriminatedUnion('state', [
  z.strictObject({ ...Common, state: z.literal('off') }),
  z.strictObject({
    ...Common,
    state: z.literal('configured'),
    /** The pool name, for the worker's sentences; never an identity. */
    name: Name,
    url: z
      .string()
      .min(1)
      .max(512)
      .superRefine((value, context) => {
        const problem = proxyUrlProblem(value);
        if (problem !== undefined) context.addIssue({ code: 'custom', message: problem });
      }),
    onDown: z.enum(['stop', 'direct']),
    credentials: z.strictObject({ username: z.string().max(512), password: z.string().max(512) }).optional(),
  }),
  z.strictObject({
    ...Common,
    state: z.literal('blocked'),
    name: Name,
    blocked: z.string().min(1).max(400),
  }),
  z.strictObject({ ...Common, state: z.literal('not-approved'), name: Name, blocked: z.string().min(1).max(400) }),
]);
export type WorkerSwitch = z.infer<typeof WorkerSwitchSchema>;

/** The audit kind written before a worker is sent a proxy's sign-in: the worker's device id and nothing else. */
export const WORKER_SWITCH_SENT = auditKind('proxies.worker-switch.sent');
export const WorkerSwitchSentDetailSchema = z.strictObject({
  worker: z.string().regex(/^fy_device_id_[A-Za-z0-9_-]{1,64}$/u),
  proxy: Name,
});
