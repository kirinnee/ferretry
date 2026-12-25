import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { InstantSchema } from '@ferretry/std';
import { FerretIdSchema, FerretRoleSchema, PackIdSchema } from '../ids.ts';
import { LaunchOriginSchema } from '../launch-origin.ts';
import { StartOptionsSchema } from '../port.ts';
import { upgradeStartQueueToFormat2 } from './start-queue.upgrade.ts';

/** What a queued start waits for, in the words the machine's own hold gives (`MachineHold.reason`), never a number someone typed. */
export const QUEUE_WAITING_FOR = ['memory', 'disk', 'load', 'daemon', 'delay'] as const;
export const QueueWaitingForSchema = z.enum(QUEUE_WAITING_FOR);
export type QueueWaitingFor = z.infer<typeof QueueWaitingForSchema>;

/** The part of a `StartRequest` a queued start keeps: everything a plain agent start carries, nothing a start never queues with. */
const QueuedRequestSchema = z.strictObject({
  name: z.string().min(1).optional(),
  parent: FerretIdSchema.optional(),
  pack: PackIdSchema.optional(),
  role: FerretRoleSchema.optional(),
  harness: z.string().min(1).optional(),
  runtime: z.string().min(1).optional(),
  login: z.string().min(1).optional(),
  folder: z.string().min(1),
  workFolder: z.string().min(1).optional(),
  prompt: z.string().optional(),
  harnessConversation: z.string().min(1).max(256).optional(),
  by: z.enum(['owner', 'ferret', 'pack', 'board', 'warden', 'loop']),
  detach: z.boolean().optional(),
  options: StartOptionsSchema.optional(),
});

/**
 * `state/ferrets/<ferret>/start-queue.json`: the whole request of a ferret that is waiting in the start line, kept so a
 * daemon restart rebuilds the line (oldest `since` first) and a release starts exactly what was asked. Written beside the
 * ferret's own record and removed the moment it starts or is stopped. It holds the request as every ferret record does:
 * the brief and the start options, never a credential (a queued ferret holds none; it is minted at launch) and never a
 * secret value (a secret is only ever named).
 */
export const QueuedStartSchema = z.strictObject({
  since: InstantSchema,
  waitingFor: QueueWaitingForSchema,
  /** The callsign the start took (the claim ledger holds it; a release never takes another). */
  name: z.string().min(1),
  origin: LaunchOriginSchema,
  request: QueuedRequestSchema,
  /** A notice the `start.decide` takers attached (saved into the ferret's details at start). */
  notice: z.string().min(1).max(4096).optional(),
  notInWardenTree: z.literal(true).optional(),
});
export type QueuedStart = z.infer<typeof QueuedStartSchema>;

export const FerretStartQueueFile = defineState({
  name: 'start-queue',
  path: '*/start-queue.json',
  store: 'json',
  // 2: the start options gained `bypass` and `modelCheck` (a queued start keeps what the model check decided). Old files lack both: an identity step.
  format: 2,
  upgrade: { from: 1, run: upgradeStartQueueToFormat2 },
  schema: QueuedStartSchema,
  mode: 0o600,
  // One request: the brief, the start options and at most the opening attachments (the attachment owner bounds those).
  maxBytes: 16 * 1024 * 1024,
});
