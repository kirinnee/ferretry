import { defineState, type FerretId } from '@ferretry/kernel/contract';
import { defineSealedDocument } from '@ferretry/core-vault/contract';
import { JsonValueSchema, type JsonValue } from '@ferretry/std';
import { z } from 'zod';
import type { AcpRecord, ChatYes } from './index.ts';

/**
 * THE RUN OF A HELD AGENT, as the next daemon finds it (agents outlive a restart, piece 2b).
 *
 * `runs/<ferret>.json` says who the agent is (a held pipe's generation, pid and start mark), where the daemon stopped reading its
 * output, which prompt and which questions are open. It never holds an answer, a right, a key or a word the agent said: the chat
 * file holds the words (masked), the Vault's sealed document holds the MCP values ({@link ACP_RUN_SECRETS}).
 */

/** The chat file of a run was written by somebody else, or a step of ours was cut short: the run ends safely and the conversation is resumed. */
export class RunTornError extends Error {
  constructor() {
    super('the chat file is torn');
    this.name = 'RunTornError';
  }
}

/** The longer yeses kept per run: beyond them only the one-time one is offered. */
export const MAX_CHAT_YESES = 16;
/** Open questions kept per run: more are refused, as today. */
export const MAX_SAVED_ASKS = 16;
/** Prompts that wait for their turn, per run (the runner's own bound: `MAX_QUEUED_PROMPTS`). */
export const MAX_SAVED_QUEUE = 32;
/** The waiting prompts together, in bytes: more is busy, as with a full queue. The door of the queue refuses, the journal never has to. */
export const MAX_SAVED_QUEUE_BYTES = 4 * 1024 * 1024;

/**
 * A run that does not fit its stored form (a field over its limit). Different from a disk that refuses: that is tried again, this
 * never fits, so `commit` rejects with it at once and the runner ends that agent and resumes the conversation.
 */
export class RunDoesNotFitError extends Error {
  constructor() {
    super('the run does not fit its stored form');
    this.name = 'RunDoesNotFitError';
  }
}

const ChoiceSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('option'),
    optionId: z.string().min(1).max(200),
    label: z.string().max(300),
    mapped: z.enum(['allow', 'deny']),
    chat: z.literal(true).optional(),
  }),
  z.strictObject({ kind: z.literal('cancel'), label: z.string().max(400), mapped: z.literal('deny') }),
]);

const ChatYesSchema = z.strictObject({ folder: z.string().min(1).max(4096), mark: z.string().min(1).max(500) });

/** A question the agent put to its client, as the card shows it (masked): the same shape as the runner's `HeldRequest`. */
export const SavedRequestSchema = z.strictObject({
  rpcId: z.union([z.string().min(1).max(200), z.number().int()]),
  requestId: z.string().min(1).max(200),
  /** The ferret's own salted id of the tool call (`correlateTool`): the later word of that tool is found by it. */
  toolKey: z.string().min(1).max(200),
  toolTitle: z.string().max(2000),
  choices: z.array(ChoiceSchema).max(18),
  view: JsonValueSchema,
  denyOnly: z.boolean(),
  chat: ChatYesSchema.optional(),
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
          /** This row is the longer yes for {@link SavedAsk.request}'s `chat`. */
          readonly chat?: true;
        }
      | { readonly kind: 'cancel'; readonly label: string; readonly mapped: 'deny' }
    )[];
    readonly view: JsonValue;
    readonly denyOnly: boolean;
    /** The project a longer yes would be for. */
    readonly chat?: ChatYes;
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
  generation: z.string().min(1).max(500),
  pid: z.number().int().positive(),
  start: z.number().int().min(0),
  /** Read the same after a restart as before. */
  handle: z.string().min(1).max(500),
  startedAt: At,
  harness: z.string().min(1).max(200),
  /** As long as `NewSessionResultSchema` lets an agent's session id be. */
  sessionId: z.string().min(1).max(500),
  /** The chat file's name (`TranscriptFiles.nameOf`). */
  transcript: z.string().min(1).max(500),
  /** +1 at every joining: our JSON-RPC ids are `life * 1_000_000 + n`. */
  life: z.number().int().min(1).max(1_000_000),
  /** `out.jsonl`: everything before it is IN the chat file. */
  place: Count,
  prompt: z
    .strictObject({
      id: z.number().int(),
      at: At,
      bytes: Count,
      sent: z.boolean(),
      /** The agent gave a sign after this prompt (an update or the answer), or a clean let-go saw nothing torn and nothing unsent. */
      heard: z.boolean().optional(),
    })
    .optional(),
  asks: z.array(SavedAskSchema).max(MAX_SAVED_ASKS),
  /**
   * The projects a person let this agent write in for as long as it runs (`id`: what Take back names). Only there once one was given: a release
   * that does not know it cannot read the file and ends that agent safely.
   */
  yeses: z
    .array(ChatYesSchema.extend({ id: z.string().min(1).max(200) }))
    .max(MAX_CHAT_YESES)
    .optional(),
  queue: z
    .array(z.string().max(1024 * 1024))
    .max(MAX_SAVED_QUEUE)
    .refine(
      queue => queue.reduce((sum, text) => sum + new TextEncoder().encode(text).byteLength, 0) <= MAX_SAVED_QUEUE_BYTES,
    ),
});

/** A longer yes as the run keeps it. */
export interface SavedYes extends ChatYes {
  readonly id: string;
}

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
  readonly prompt?: {
    readonly id: number;
    readonly at: string;
    readonly bytes: number;
    readonly sent: boolean;
    /** True = the agent gave a sign after this prompt (an update or the answer), or a clean let-go saw nothing torn and nothing unsent. */
    readonly heard?: boolean;
  };
  readonly asks: readonly SavedAsk[];
  readonly yeses?: readonly SavedYes[];
  readonly queue: readonly string[];
}

/**
 * What the chat file's length said before a step and what the step makes of it: "at length `at` I add `bytes` bytes, then the run
 * is `after`". Join: length `at` = not written; `at + bytes` = written; anything else = torn.
 */
export const RunIntentSchema = z.strictObject({ at: Count, bytes: Count, after: AcpRunSchema });

/**
 * `runs/<ferret>.json`: the run as of the last step known to be in the chat file, the chat file's length then (`length`: a file that
 * is longer or shorter was written by somebody else) and, while a step is on its way, that step's intent. One write per step.
 */
export const ACP_RUNS = defineState({
  name: 'run',
  path: 'runs/*.json',
  store: 'json',
  format: 1,
  // The waiting prompts (4 MB) twice (the run and the intent's run), each as JSON writes them (a control character takes six bytes).
  maxBytes: 64 * 1024 * 1024,
  schema: z.strictObject({ run: AcpRunSchema, length: Count, intent: RunIntentSchema.optional() }),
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
   * files do, BEFORE their bytes are counted. A masker that cannot be used writes nothing and commits nothing. A run that does not
   * fit its stored form is a different thing: it REJECTS at once with {@link RunDoesNotFitError} (never waits), and so does a run
   * whose chat file turned out torn ({@link RunTornError}): the runner ends that agent and resumes.
   */
  commit(records: readonly AcpRecord[], change: (run: AcpRun) => AcpRun): Promise<void>;
  /**
   * Values of the MCP servers that changed while the agent was away (a renewed token): masked from now on, old AND new, to the end of
   * the run, and sealed with it. `false`: they could not be sealed (they still mask in this life).
   */
  addSecrets(values: readonly string[]): Promise<boolean>;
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
