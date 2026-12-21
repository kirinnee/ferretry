/**
 * STARTING A FERRET ON A LINKED MACHINE (FT-24 part b), as the daemon asks it. The daemon NEVER sends a command: it sends
 * named choices, and the host builds argv, environment and home itself from its own disk. So there is no argv, no
 * environment, no path, no tool-server setup and no credential here, the objects are closed, and every value that could
 * reach a command line has a grammar that cannot begin with `-` or hold a space or a line break.
 *
 *   - method `tails.start` -> answer. Served only by a Tail host on a linked machine. Keyed by ferret + launch number:
 *     asked again with the same body it answers what became of it and starts nothing.
 */
import { z } from 'zod';

const FERRET = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u;
/** A folder's name as `fyd tails allow` writes it. */
const FOLDER = /^[a-z0-9][a-z0-9._-]{0,63}$/u;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,127}$/u;
const EFFORT = /^[a-z][a-z0-9_-]{0,31}$/u;
const PLUGIN = /^[a-z][a-z0-9-]{0,63}$/u;
/** The most of the instructions, and of the first prompt, in one start. Both go to a file or the pane, never to argv. */
const HOST_START_TEXT_MAX = 256 * 1024;

/** What a value that reaches a command line may hold, for the host to check once more where the line is built. */
export const HOST_START_GRAMMAR = {
  model: MODEL,
  effort: EFFORT,
  conversation: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu,
} as const;

const Text = z
  .string()
  .max(HOST_START_TEXT_MAX)
  .refine(value => !value.includes('\0'));

/** A launch ledger's id, as a host names it (`HostHeld.ledger`). */
export const LEDGER_ID = z.string().min(1).max(64);

export const HostStartRequestSchema = z.strictObject({
  ferretId: z.string().regex(FERRET),
  /** The ledger the daemon read last and placed this start against: a host whose records were replaced since refuses. */
  ledger: LEDGER_ID,
  /** Counts this ferret's launches, from 1. */
  launch: z.number().int().min(1).max(2_147_483_647),
  /** A plugin id: which ones this machine runs is its consent's to say, per folder. */
  harness: z.string().regex(PLUGIN),
  /** Version 1: the machine's own sign-in, and no other. */
  login: z.literal('host'),
  folder: z.string().regex(FOLDER),
  model: z.string().regex(MODEL).optional(),
  effort: z.string().regex(EFFORT).optional(),
  mode: z.enum(['auto', 'interactive']),
  instructions: Text,
  prompt: Text.optional(),
  conversation: z.strictObject({ kind: z.enum(['new', 'resume']), id: z.uuid() }),
});
export type HostStartRequest = z.infer<typeof HostStartRequestSchema>;

/**
 * `running`: it runs (now, or from the first time this was asked). Its `prompt`: `not-typed`, certain, so the first
 * prompt may be sent; `unknown`, it may or may not be in the pane, so only a person sends it again; absent, nothing to
 * do. `stopped`: it ran and was stopped. `unknown`: the host
 * cannot say yet; nothing may be started again on the strength of this. `not-available`: this host cannot start ferrets.
 */
export const HostStartAnswerSchema = z.discriminatedUnion('answer', [
  z.strictObject({ answer: z.literal('running'), prompt: z.enum(['not-typed', 'unknown']).optional() }),
  z.strictObject({ answer: z.literal('stopped') }),
  z.strictObject({ answer: z.literal('unknown') }),
  z.strictObject({ answer: z.literal('not-available') }),
  z.strictObject({ answer: z.literal('refused'), reason: z.string().max(512) }),
]);
export type HostStartAnswerWire = z.infer<typeof HostStartAnswerSchema>;

/**
 * What a linked host adds to `tails.resume`: the id of the launch ledger it answers from, and what that ledger and the
 * starts still on their way to it hold. `null`: it cannot read them, which says nothing about what runs. A launch that is
 * not listed ended only when the ledger id is the one the start was sent to.
 */
export const HostHeldSchema = z.object({
  ledger: LEDGER_ID.nullable(),
  launches: z
    .array(
      z.object({
        ferretId: z.string().regex(FERRET),
        launch: z.number().int().min(1),
        state: z.enum(['starting', 'running', 'stopped', 'failed']),
        prompt: z.enum(['not-typed', 'unknown']).optional(),
      }),
    )
    .max(1_024)
    .nullable(),
});
export type HostHeld = z.infer<typeof HostHeldSchema>;
