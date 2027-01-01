import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { PairedDeviceIdSchema } from '@ferretry/plugin-access/contract';
import { REACHES_MAX, WHY_MAX, YES_ALLOWS, YES_MAX_MINUTES } from '@ferretry/plugin-remotes/contract';
import { z } from 'zod';

/**
 * COMMANDS ON A WORKER COMPUTER (docs/remotes.md, "Commands"). A ferret asks for one worker and a time; the person answers on a card with
 * the passkey THE WORKER checks; from then on that ferret and the ferrets it started run commands there, each written down first.
 *
 * NOTHING HERE OPENS A WORKER. The worker holds the grant, made from the person's own signature (`plugin-remotes`, `contract/yes.ts`). What
 * this plugin keeps is a note of it, so that it can ask the one thing the worker cannot know: which ferret is asking.
 */

/** Names one run, or one press, for ever. Made by whoever asks, so a second try is the same one. */
export const OnceSchema = z.string().regex(/^[a-z0-9]{16,64}$/u);
/** The times the card offers, in minutes; a ferret may ask for any whole number of minutes up to the last. */
export const OFFERED_MINUTES = [60, 240, 480, YES_MAX_MINUTES] as const;
export const DEFAULT_MINUTES = 240;
/** After a No the same ferret is told so for this long, and the person is not asked again. */
export const NO_LASTS_MS = 10 * 60_000;
/** A run whose reader went away is stopped after this long, unless it was started with `--keep`. */
export const UNREAD_ENDS_MS = 30_000;
/** What a run printed stays readable this long after its end. */
export const ENDED_KEEPS_MS = 10 * 60_000;
/** The longest one read waits for something new: well under {@link UNREAD_ENDS_MS}, which is counted from when a read came. */
export const READ_WAIT_MAX_MS = 10_000;

const MinutesSchema = z.number().int().min(1).max(YES_MAX_MINUTES);
const Sentence = z.string().min(1).max(600);
const Ms = z.number().int().min(0);
/** What a yes allows, in the order it is shown and signed. */
const AllowsSchema = z.array(z.enum(YES_ALLOWS)).min(1);

/** A worker as a person and a ferret are told of it. Its own words but for `name`: `reaches` is the person's line, kept there. */
export const WorkerCardSchema = z.strictObject({
  id: PairedDeviceIdSchema,
  /** The name it was ADDED under, which it can not change: what it is called everywhere, and found by. This machine's word, and not signed. */
  name: z.string(),
  /** What it calls itself today. This one stands in the signed words, so a page shows it wherever it is not `name`. */
  itself: z.string(),
  user: z.string(),
  reaches: z.string(),
  /** What a yes there allows today. A card written down before there was a list is one for commands. */
  can: AllowsSchema.default(['run']),
  /** The end of its id, when another connected computer bears one of its two names. */
  sign: z.string().max(8).optional(),
});
export type WorkerCard = z.infer<typeof WorkerCardSchema>;

const RefusedSchema = z.strictObject({ kind: z.literal('refused'), sentence: Sentence });
/** What the owner signed was refused. `byWorker`: the worker looked at it and said no, so another passkey may be the right one. */
const SignedRefusedSchema = RefusedSchema.extend({ byWorker: z.literal(true).optional() });

// ─── a ferret's side ───────────────────────────────────────────────────────────────────────────────────────────────────

export const AskRequestSchema = z.strictObject({
  /** A device id, or the name when exactly one worker has it. */
  worker: z.string().min(1).max(128),
  minutes: MinutesSchema,
  why: z.string().trim().min(1).max(WHY_MAX),
});
export type AskRequest = z.infer<typeof AskRequestSchema>;

export const AskAnswerSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('asked'), worker: WorkerCardSchema, ask: z.string() }),
  /** It may already: nothing is asked. */
  z.strictObject({ kind: z.literal('may'), worker: WorkerCardSchema, until: Ms }),
  RefusedSchema,
]);
export type AskAnswer = z.infer<typeof AskAnswerSchema>;

export const MineAnswerSchema = z.strictObject({
  /** Names of computers whose link ended a moment ago: they come back by themselves. */
  comingBack: z.array(z.string()),
  workers: z.array(
    WorkerCardSchema.extend({
      /** How it stands for the ferret that asks. */
      stands: z.enum(['may', 'asked', 'no', 'not-asked']),
      /** `may`: when that ends. `no`: when the No was given. */
      at: Ms.optional(),
    }),
  ),
});
export type MineAnswer = z.infer<typeof MineAnswerSchema>;

export const RunRequestSchema = z.strictObject({
  id: OnceSchema,
  worker: z.string().min(1).max(128),
  argv: z.array(z.string()).min(1),
  dir: z.string().min(1).optional(),
  keep: z.literal(true).optional(),
});
export type RunRequest = z.infer<typeof RunRequestSchema>;

export const RunAnswerSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('running'), run: OnceSchema, worker: z.string() }),
  RefusedSchema,
]);
export type RunAnswer = z.infer<typeof RunAnswerSchema>;

/** A live terminal there. It is opened for the ferret here, under a name its own terminal tools know. */
export const TerminalRequestSchema = z.strictObject({
  worker: z.string().min(1).max(128),
  name: z.string().min(1).max(64),
  dir: z.string().min(1).optional(),
});
export type TerminalRequest = z.infer<typeof TerminalRequestSchema>;

export const TerminalAnswerSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('opened'), name: z.string(), title: z.string(), worker: z.string() }),
  RefusedSchema,
]);
export type TerminalAnswer = z.infer<typeof TerminalAnswerSchema>;

/** A web page there, in a browser that stands for the one yes. It is the ferret's own page here, under a name its own browser tools know. */
export const PageRequestSchema = z.strictObject({
  worker: z.string().min(1).max(128),
  url: z.string().min(1).max(8_192),
  name: z.string().min(1).max(64),
});
export type PageRequest = z.infer<typeof PageRequestSchema>;

export const PageAnswerSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('opened'), name: z.string(), worker: z.string() }),
  RefusedSchema,
]);
export type PageAnswer = z.infer<typeof PageAnswerSchema>;

/** How a run is over. `refused`: nothing ran. `lost`: what it did is not known, and it is never sent again. */
export const RunEndSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('ended'),
    /** `null`: a signal ended it. */
    code: z.number().int().nullable(),
    signal: z.string().optional(),
    dropped: Ms,
    left: z.enum(['ours', 'theirs']).optional(),
    /** Why it was stopped from this side, when it was. */
    because: Sentence.optional(),
  }),
  RefusedSchema,
  z.strictObject({ kind: z.literal('lost'), started: z.boolean(), sentence: Sentence }),
]);
export type RunEnd = z.infer<typeof RunEndSchema>;

/** Part of what one stream printed: as text with the stored secrets hidden, or in base64 when it is no text. */
export const PieceSchema = z.union([
  z.strictObject({ fd: z.union([z.literal(1), z.literal(2)]), text: z.string() }),
  z.strictObject({ fd: z.union([z.literal(1), z.literal(2)]), b64: z.string() }),
]);
export type Piece = z.infer<typeof PieceSchema>;

export const ReadAnswerSchema = z.strictObject({
  worker: z.string(),
  pieces: z.array(PieceSchema),
  /** Where the next read begins in each stream. */
  out: Ms,
  err: Ms,
  /** Stands once the run is over AND everything it printed has been read. */
  end: RunEndSchema.optional(),
});
export type ReadAnswer = z.infer<typeof ReadAnswerSchema>;

export const RunsAnswerSchema = z.strictObject({
  runs: z.array(
    z.strictObject({ run: OnceSchema, worker: z.string(), command: z.string(), at: Ms, over: z.boolean() }),
  ),
});
export type RunsAnswer = z.infer<typeof RunsAnswerSchema>;

export const DoneSchema = z.strictObject({ done: z.boolean() });

// ─── a person's side ───────────────────────────────────────────────────────────────────────────────────────────────────

const Base64Url = z.string().regex(/^[A-Za-z0-9_-]+$/u);
/** The browser's answer, without the passkey's id: that one never leaves the page. */
export const ProofSchema = z.strictObject({
  clientDataJSON: Base64Url.max(5_462),
  authenticatorData: Base64Url.max(5_462),
  signature: Base64Url.max(1_366),
});

export const OpenAskSchema = z.strictObject({
  /** The Request it stands as. */
  ask: z.string(),
  ferret: FerretIdSchema,
  ferretName: z.string(),
  /** What the worker says of itself now; the last known, when it is away. */
  worker: WorkerCardSchema,
  connected: z.boolean(),
  minutes: MinutesSchema,
  why: z.string(),
  askedAt: Ms,
});
export type OpenAsk = z.infer<typeof OpenAskSchema>;

export const GrantRowSchema = z.strictObject({
  ferret: FerretIdSchema,
  ferretName: z.string(),
  worker: PairedDeviceIdSchema,
  workerName: z.string(),
  why: z.string(),
  allows: AllowsSchema,
  since: Ms,
  until: Ms,
});
export type GrantRow = z.infer<typeof GrantRowSchema>;

export const ViewAnswerSchema = z.strictObject({
  /** Linked workers that take commands. */
  workers: z.array(WorkerCardSchema),
  /** Why no web page opens on one that could be expected to, by its id: what a person can do about it there. */
  noPages: z.record(z.string(), Sentence).default({}),
  asks: z.array(OpenAskSchema),
  grants: z.array(GrantRowSchema),
});
export type ViewAnswer = z.infer<typeof ViewAnswerSchema>;

/** What a worker says of itself to one press, sign for sign: the words that are signed. */
export const WorkerSaysSchema = z.strictObject({
  id: PairedDeviceIdSchema,
  name: z.string(),
  user: z.string(),
  reaches: z.string(),
});
export type WorkerSays = z.infer<typeof WorkerSaysSchema>;

/** One press: the worker draws a number for it and says what it is. */
export const PressRequestSchema = z.strictObject({ press: OnceSchema });
export const PressAnswerSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('number'), number: OnceSchema, worker: WorkerSaysSchema }),
  RefusedSchema,
]);
export type PressAnswer = z.infer<typeof PressAnswerSchema>;

export const AnswerRequestSchema = z.discriminatedUnion('say', [
  z.strictObject({ say: z.literal('no') }),
  z.strictObject({
    say: z.literal('yes'),
    press: OnceSchema,
    minutes: MinutesSchema,
    proof: ProofSchema,
    /** What the card said and the signature covers; absent, it was commands alone. */
    allows: AllowsSchema.optional(),
  }),
]);
export type AnswerRequest = z.infer<typeof AnswerRequestSchema>;

export const AnsweredSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('allowed'), until: Ms }),
  z.strictObject({ kind: z.literal('no') }),
  /** It was answered, or is over, elsewhere. */
  z.strictObject({ kind: z.literal('gone') }),
  SignedRefusedSchema,
]);
export type Answered = z.infer<typeof AnsweredSchema>;

export const ReachesRequestSchema = z.strictObject({
  press: OnceSchema,
  next: z.string().max(REACHES_MAX),
  proof: ProofSchema,
});
export const ReachesAnswerSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('kept') }),
  SignedRefusedSchema,
]);
export type ReachesAnswer = z.infer<typeof ReachesAnswerSchema>;

/** One command as it is written down: a line before it leaves, and a line at its end. */
export const CommandLineSchema = z.discriminatedUnion('line', [
  z.strictObject({
    format: z.literal(2),
    line: z.literal('sent'),
    run: OnceSchema,
    at: Ms,
    /** The ferret that ran it; `grant` is the ferret the person said yes to. */
    ferret: FerretIdSchema,
    ferretName: z.string(),
    grant: FerretIdSchema,
    /** The words of the command with what looks like a key or a password hidden. */
    command: z.array(z.string()),
    dir: z.string().optional(),
  }),
  /** A live terminal, before it is opened. What is typed in it is not written down. */
  z.strictObject({
    format: z.literal(2),
    line: z.literal('opened'),
    run: OnceSchema,
    at: Ms,
    ferret: FerretIdSchema,
    ferretName: z.string(),
    grant: FerretIdSchema,
    terminal: z.string(),
    dir: z.string().optional(),
  }),
  z.strictObject({ format: z.literal(2), line: z.literal('over'), run: OnceSchema, at: Ms, end: RunEndSchema }),
]);
export type CommandLine = z.infer<typeof CommandLineSchema>;

/** One web page as it is written down: before it is opened, and when its browser is over. */
export const PageLineSchema = z.discriminatedUnion('line', [
  z.strictObject({
    format: z.literal(1),
    line: z.literal('page'),
    run: OnceSchema,
    at: Ms,
    ferret: FerretIdSchema,
    ferretName: z.string(),
    grant: FerretIdSchema,
    /** Its host and port alone, for the rest of an address can carry a key. Where it goes afterwards is not written down. */
    page: z.string(),
  }),
  z.strictObject({ format: z.literal(1), line: z.literal('over'), run: OnceSchema, at: Ms, end: RunEndSchema }),
]);
export type PageLine = z.infer<typeof PageLineSchema>;

export const CommandRowSchema = z.strictObject({
  run: OnceSchema,
  at: Ms,
  ferret: FerretIdSchema,
  ferretName: z.string(),
  /** Empty for a live terminal and a web page. */
  command: z.array(z.string()),
  /** The name of a live terminal. */
  terminal: z.string().optional(),
  /** The host of a web page. */
  page: z.string().optional(),
  dir: z.string().optional(),
  /** Absent: no end was written (it still runs, or the daemon stopped while it ran). */
  end: RunEndSchema.optional(),
});
export type CommandRow = z.infer<typeof CommandRowSchema>;
/** The newest first. */
export const CommandsAnswerSchema = z.strictObject({ rows: z.array(CommandRowSchema), more: z.boolean() });
export type CommandsAnswer = z.infer<typeof CommandsAnswerSchema>;
