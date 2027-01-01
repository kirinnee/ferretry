import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { defineEvent, defineState } from '@ferretry/kernel/contract';
import { PairedDeviceIdSchema } from '@ferretry/plugin-access/contract';
import { allowsKnown } from '@ferretry/plugin-remotes/contract';
import { z } from 'zod';
import { sameLine } from './command-lines.upgrade.ts';
import { ledgerWithAllows } from './ledger.upgrade.ts';
import { CommandLineSchema, PageLineSchema, WorkerCardSchema } from './wire.ts';

const Ms = z.number().int().min(0);
/** What a yes allows, as it is kept: one more thing a yes can allow is no other form of the file. */
const KeptAllows = z.array(z.string()).transform(names => [...allowsKnown(names)]);

/**
 * What this side remembers over a restart. IT OPENS NOTHING: a grant written in here by hand meets a worker that holds none. Taking a line
 * out ends the grant on the worker too, at the next link.
 */
export const LedgerSchema = z.strictObject({
  format: z.literal(2),
  /** One waiting question for each ferret and worker. */
  asks: z.array(
    z.strictObject({
      ask: z.string(),
      ferret: FerretIdSchema,
      worker: WorkerCardSchema.extend({ can: KeptAllows }),
      minutes: z.number().int().min(1),
      why: z.string(),
      askedAt: Ms,
    }),
  ),
  grants: z.array(
    z.strictObject({
      ferret: FerretIdSchema,
      worker: PairedDeviceIdSchema,
      workerName: z.string(),
      why: z.string(),
      /** What the yes covers. */
      allows: KeptAllows,
      since: Ms,
      until: Ms,
      /** The paired device the yes came from; absent from a browser that gave none. Revoked, it takes the grant along. */
      by: PairedDeviceIdSchema.optional(),
      /** How many commands were sent under it. */
      commands: z.number().int().min(0),
      /** And how many of each other thing it covers, by its name. */
      others: z.record(z.string(), z.number().int().min(0)),
    }),
  ),
  nos: z.array(z.strictObject({ ferret: FerretIdSchema, worker: PairedDeviceIdSchema, at: Ms })),
});
export type Ledger = z.infer<typeof LedgerSchema>;
export const EMPTY_LEDGER: Ledger = { format: 2, asks: [], grants: [], nos: [] };

export const WorkerAccessLedger = defineState({
  name: 'worker-access-ledger',
  path: 'ledger.json',
  store: 'json',
  format: 2,
  upgrade: { from: 1, run: ledgerWithAllows },
  schema: LedgerSchema,
  maxBytes: 4 * 1_048_576,
});

/** The most one worker's list of commands takes; the oldest go first. */
export const COMMAND_LOG_MAX_BYTES = 4 * 1_048_576;

/** Every command sent to one worker, whole. One file for each worker, by its device id. */
export const WorkerCommandsLog = defineState({
  name: 'worker-commands',
  path: 'commands/*.jsonl',
  store: 'jsonl',
  format: 2,
  upgrade: { from: 1, run: sameLine },
  schema: CommandLineSchema,
});

/**
 * Every web page opened on one worker, in a file beside its commands and within the same bound. A file of its own, so that the list of commands
 * keeps its format: an update over several versions at once would find it two formats behind and lose it.
 */
export const WorkerPagesLog = defineState({
  name: 'worker-pages',
  path: 'pages/*.jsonl',
  store: 'jsonl',
  format: 1,
  schema: PageLineSchema,
});

/** One word for each pane that is about to come in, for some seconds ({@link WORD_LASTS_MS}). Read by that pane alone. */
export const PaneWords = defineState({
  name: 'pane-words',
  path: 'pane-words/*',
  store: 'opaque',
  format: 1,
  mode: 0o600,
  onDamaged: { narrower: 'no live terminal on a worker computer can be opened; those that stand go on' },
});

/** A question, a grant or a worker's words changed. A wake-up: read the truth again. */
export const WorkerAccessChanged = defineEvent('worker-access.changed', z.strictObject({ at: Ms }));
