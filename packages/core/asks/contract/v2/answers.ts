import { defineEvent } from '@ferretry/kernel/contract';
import { type Brand, InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { AskIdSchema, RaiseKeySchema } from './ids.ts';
import { AnswerInputSchema, AskAboutSchema } from './input.ts';

/** An answer's own id: each answer is applied once by it, however often it is read (PLAN §4). */
export type AnswerId = Brand<string, 'AnswerId'>;
export const AnswerIdSchema = z
  .string()
  .regex(/^an_[0-9a-f]{24}$/u, 'an answer id is an_ and 24 hex digits')
  .transform(value => value as AnswerId);

/**
 * Who answered: the owner at the machine (`host`), from a paired device (`device:<holder>`), or a LEAD ferret over its
 * sub-ferret's ask (its ferret id). The feed says which, so a reader checks `isOwner(by)` before it treats an answer as the owner's.
 */
export const AnswererV2Schema = z.string().regex(/^[^\s]{1,160}$/u, 'host, device:<holder> or a lead ferret id');

/** One answer a raiser reads back (§2.1): what `AskFull.answer` holds, with the ids a source needs to apply it once. */
export const AskAnswerV2Schema = z.strictObject({
  answerId: AnswerIdSchema,
  /** The machine id of the ask it answers. */
  ask: AskIdSchema,
  by: AnswererV2Schema,
  /** Owner answer order, durable and increasing machine-wide: the order a consumer applies them in. */
  sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  answer: AnswerInputSchema,
  at: InstantSchema,
  /** The raise key the ask was raised with, when the store still knows it. */
  raiseKey: RaiseKeySchema.optional(),
  /**
   * Whether the DEVICE that answered could start ferrets at the moment it answered (Gate's rule: it held `fleet.configure`, and, when the
   * owner asks for the passkey at each act, held that too): `true`, `false` (a `fy pair --limited` device, or a full one that gave the yes
   * without the passkey asked each time; an unreadable machine policy reads as false), or ABSENT when that was not known (an answer from
   * before this mark, the host, a lead ferret, or a call that carried no grants). Set by the daemon from the call, never from the body, kept
   * with the answer and never worked out again on read.
   */
  mayStartFerrets: z.boolean().optional(),
});
export type AskAnswerV2 = z.infer<typeof AskAnswerV2Schema>;

/** What `apply` is handed: the answer before the engine has numbered it (the order is assigned on commit). */
export type ApplyingAnswer = Omit<AskAnswerV2, 'sequence'>;

/**
 * The scope of an `answers` read. A caller always reads the asks IT raised (the store knows who raised each one); these
 * only narrow that: by raise key, by what the ask is about, or one ask.
 */
export const AnswersScopeSchema = z.strictObject({
  raiseKey: RaiseKeySchema.optional(),
  about: AskAboutSchema.optional(),
  ask: AskIdSchema.optional(),
});
export type AnswersScope = z.infer<typeof AnswersScopeSchema>;

/**
 * The cursor a consumer keeps: pass `answerCursor(lastAppliedAnswer)` as `after` to read what came later. It is a keyset on
 * `(sequence, answerId)`, so answers that land between reads are never skipped or repeated.
 */
export const answerCursor = (answer: Pick<AskAnswerV2, 'sequence' | 'answerId'>): string =>
  Buffer.from(JSON.stringify([answer.sequence, answer.answerId])).toString('base64url');

/** The position a cursor names, or `undefined` for a malformed one. */
export function parseAnswerCursor(text: string): { readonly sequence: number; readonly answerId: string } | undefined {
  try {
    const parsed = z
      .tuple([z.number().int().nonnegative(), z.string()])
      .parse(JSON.parse(Buffer.from(text, 'base64url').toString('utf8')));
    return { sequence: parsed[0], answerId: parsed[1] };
  } catch {
    return undefined;
  }
}

/** Answers in the order a consumer applies them: by sequence, then id. */
export const compareAnswers = (
  a: Pick<AskAnswerV2, 'sequence' | 'answerId'>,
  b: Pick<AskAnswerV2, 'sequence' | 'answerId'>,
) => a.sequence - b.sequence || (a.answerId < b.answerId ? -1 : a.answerId > b.answerId ? 1 : 0);

/**
 * An answer landed (a wake-up, at most once: the truth is `answers`). It carries the MACHINE id, so a raiser that holds
 * `^A12` knows which ask moved without a ferret's board.
 */
export const AskAnsweredV2 = defineEvent(
  'asks.v2.answered',
  z.strictObject({
    ask: AskIdSchema,
    answerId: AnswerIdSchema,
    /** Who raised the ask (a plugin id), so a source wakes only for its own. */
    raiser: z.string().min(1).max(40),
  }),
);

/**
 * Something about the machine's asks changed (raised, closed, answered, snoozed): a wake-up for views and caches, at most
 * once per change, never the truth (read `find`). `ask` names the ask when the publisher knows it; absent, the change is
 * machine-wide. Published from asks.sqlite.
 */
export const AsksChangedV2 = defineEvent('asks.v2.changed', z.strictObject({ ask: AskIdSchema.optional() }));

/**
 * An ask was archived (R1, retention): it left every default list and kept its last version, and it is still opened by its
 * reference. `ferret` is the ferret that raised it, when one did. A wake-up for the plugins that keep a row about an ask
 * (the agenda's seen marks), delivered at most once; never the truth (read `show`).
 */
export const AskArchivedV2 = defineEvent(
  'asks.v2.archived',
  z.strictObject({ ask: AskIdSchema, ferret: z.string().min(1).optional() }),
);
