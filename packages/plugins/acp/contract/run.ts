import { defineState, type FerretId } from '@ferretry/kernel/contract';
import { defineSealedDocument } from '@ferretry/core-vault/contract';
import { JsonValueSchema, type JsonValue } from '@ferretry/std';
import { z } from 'zod';
import type { AcpRecord } from './index.ts';

/**
 * THE RUN OF A HELD AGENT, as the next daemon finds it (agents outlive a restart, piece 2b).
 *
 * `runs/<ferret>.json` says who the agent is (a held pipe's generation, pid and start mark), where the daemon stopped reading its
 * output, which prompt and which questions are open. It never holds an answer, a right, a key or a word the agent said: the chat
 * file holds the words (masked), the Vault's sealed document holds the MCP values ({@link ACP_RUN_SECRETS}).
 */

/** Open questions kept per run: more are refused, as today. */
export const MAX_SAVED_ASKS = 16;
/** Prompts that wait for their turn, per run (the runner's own bound). */
export const MAX_SAVED_QUEUE = 32;

const ChoiceSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('option'),
    optionId: z.string().min(1).max(400),
    label: z.string().max(400),
    mapped: z.enum(['allow', 'deny']),
  }),
  z.strictObject({ kind: z.literal('cancel'), label: z.string().max(400), mapped: z.literal('deny') }),
]);

/** A question the agent put to its client, as the card shows it (masked): the same shape as the runner's `HeldRequest`. */
export const SavedRequestSchema = z.strictObject({
  rpcId: z.union([z.string().min(1).max(200), z.number().int()]),
  requestId: z.string().min(1).max(200),
  /** The ferret's own salted id of the tool call (`correlateTool`): the later word of that tool is found by it. */
  toolKey: z.string().min(1).max(200),
  toolTitle: z.string().max(400),
  choices: z.array(ChoiceSchema).max(32),
  view: JsonValueSchema,
  denyOnly: z.boolean(),
});

/**
 * Which question is open, as the card shows it. Never the answer, never a right. `answering`: an answer is on its way (not which).
 * `request` is the runner's `HeldRequest` (daemon/lib/permission.ts); the stored form is the same fields.
 */
export interface SavedAsk {
  readonly request: {
    readonly rpcId: string | number;
    readonly requestId: string;
    readonly toolKey: string;
    readonly toolTitle: string;
    readonly choices: readonly (
      | {
          readonly kind: 'option';
          readonly optionId: string;
          readonly label: string;
          readonly mapped: 'allow' | 'deny';
        }
      | { readonly kind: 'cancel'; readonly label: string; readonly mapped: 'deny' }
    )[];
    readonly view: JsonValue;
    readonly denyOnly: boolean;
  };
  readonly forExtension: boolean;
  readonly answering: boolean;
}

const SavedAskSchema = z.strictObject({
  request: SavedRequestSchema,
  forExtension: z.boolean(),
  answering: z.boolean(),
});

const At = z.string().refine(value => Number.isFinite(Date.parse(value)));
const Count = z
  .number()
  .int()
  .min(0)
  .max(2 ** 40);

/** The stored form of one run. Number `v`: another number is read as unreadable. */
export const AcpRunSchema = z.strictObject({
  v: z.literal(1),
  /** Of the held pipe (`HeldPipe.generation`), `pid` and `start` as it names them: exactly this process, proved before any signal. */
  generation: z.string().min(1).max(200),
  pid: z.number().int().positive(),
  start: z.number().int().min(0),
  /** Read the same after a restart as before. */
  handle: z.string().min(1).max(300),
  startedAt: At,
  harness: z.string().min(1).max(200),
  sessionId: z.string().min(1).max(300),
  /** The chat file's name (`TranscriptFiles.nameOf`). */
  transcript: z.string().min(1).max(300),
  /** +1 at every joining: our JSON-RPC ids are `life * 1_000_000 + n`. */
  life: z.number().int().min(1).max(1_000_000),
  /** `out.jsonl`: everything before it is IN the chat file. */
  place: Count,
  prompt: z.strictObject({ id: z.number().int(), at: At, bytes: Count, sent: z.boolean() }).optional(),
  asks: z.array(SavedAskSchema).max(MAX_SAVED_ASKS),
  queue: z.array(z.string().max(1024 * 1024)).max(MAX_SAVED_QUEUE),
});

export interface AcpRun {
  readonly v: 1;
  readonly generation: string;
  readonly pid: number;
  readonly start: number;
  readonly handle: string;
  readonly startedAt: string;
  readonly harness: string;
  readonly sessionId: string;
  readonly transcript: string;
  readonly life: number;
  readonly place: number;
  readonly prompt?: { readonly id: number; readonly at: string; readonly bytes: number; readonly sent: boolean };
  readonly asks: readonly SavedAsk[];
  readonly queue: readonly string[];
}

/**
 * What the chat file's length said before a step and what the step makes of it: "at length `at` I add `bytes` bytes, then the run
 * is `after`". Join: length `at` = not written; `at + bytes` = written; anything else = torn.
 */
export const RunIntentSchema = z.strictObject({ at: Count, bytes: Count, after: AcpRunSchema });

/** `runs/<ferret>.json`: the settled run and, while a step is on its way, that step's intent. One write per step. */
export const ACP_RUNS = defineState({
  name: 'run',
  path: 'runs/*.json',
  store: 'json',
  format: 1,
  maxBytes: 16 * 1024 * 1024,
  schema: z.strictObject({ run: AcpRunSchema, intent: RunIntentSchema.optional() }),
  onDamaged: { narrower: 'a damaged run file reads as unreadable: nothing is sent and no second agent is started' },
});

/**
 * The MCP values of a run (env and headers, as written and as JSON writes them), SEALED under the Vault's own key: one entry per
 * ferret, a JSON array of strings, removed with the run. Never a plain file (docs/secrets.md).
 */
export const ACP_RUN_SECRETS = defineSealedDocument({ name: 'run-secrets', path: 'run-secrets.json' });

// ─── the journal ──────────────────────────────────────────────────────────────────────────────────────────────────

/** One run's journal: its records and its changes, strictly in order. */
export interface RunJournal {
  readonly run: AcpRun;
  /**
   * The records AND the change of the run as ONE thing over a crash: both or neither. Resolves when it is on the disk; while the
   * chat file cannot be written it does not resolve, so the reader stops. The records are masked, then cut, as the transcript
   * files do, BEFORE their bytes are counted. A masker that cannot be used writes nothing and commits nothing.
   */
  commit(records: readonly AcpRecord[], change: (run: AcpRun) => AcpRun): Promise<void>;
  /** Everything committed is settled and the place durable: from here `run.place` may be erased. */
  settled(): Promise<number>;
  /** The run is over: run file and sealed values go. */
  end(): Promise<void>;
}

/** What `RunJournals.open` finds. */
export type RunOpening =
  | { readonly kind: 'none' | 'unreadable' | 'closed' | 'torn' }
  | { readonly kind: 'open'; readonly journal: RunJournal; readonly secrets: readonly string[] };

export interface RunJournals {
  /** Before the agent hears its first prompt. `unavailable`: the run file or the sealed values cannot be written. */
  create(run: AcpRun, secrets: readonly string[]): Promise<RunJournal | 'unavailable'>;
  /**
   * Values are registered for masking BEFORE it answers `open`. `closed` = the Vault is not open or an entry is gone. `torn` =
   * somebody else wrote into the chat file (or a crash cut a step in the middle).
   */
  open(ferret: FerretId): Promise<RunOpening>;
  list(): Promise<readonly FerretId[]>;
  forget(ferret: FerretId): Promise<void>;
}
