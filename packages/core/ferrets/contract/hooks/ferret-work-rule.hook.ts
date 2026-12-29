import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';
import type { FerretId } from '../ids.ts';

/**
 * TWO MOMENTS OF A FERRET THAT NEED A WORD FROM WHOEVER KEEPS ITS WORK (docs/board.md "Every wish gets its task"):
 *
 * - `prompt`: a message goes in. The word is added to what the agent reads, never to what the person typed.
 * - `hand-over`: a shell command is about to commit, push or open a pull request. The word is why it may not, with the command
 *   that cures it.
 */
export const WORK_RULE_EVENTS = ['prompt', 'hand-over'] as const;
export const WorkRuleEventSchema = z.enum(WORK_RULE_EVENTS);
export type WorkRuleEvent = z.infer<typeof WorkRuleEventSchema>;

/**
 * What a harness's own hook asks: `POST /v1/ferrets/hook-ask`. Strict, and one word: never the command, the message or a folder.
 * WHICH ferret it is about is decided by the caller's own credential.
 */
export const WorkRuleRequestSchema = z.strictObject({ event: WorkRuleEventSchema });

/** The word of whoever keeps a ferret's work; `undefined`: nothing to say, and the ferret goes on. */
export interface FerretWorkRule {
  /** What the agent reads beside the message that goes in now. */
  readonly note: (ferret: FerretId) => Promise<string | undefined>;
  /** Why this ferret may not hand work over now. */
  readonly handOver: (ferret: FerretId) => Promise<string | undefined>;
}

const isWorkRule = (value: unknown): value is FerretWorkRule => {
  if (typeof value !== 'object' || value === null) return false;
  const { note, handOver } = value as { readonly note?: unknown; readonly handOver?: unknown };
  return typeof note === 'function' && typeof handOver === 'function';
};

/** Board says it. FAIL OPEN: nobody there, late or broken is "nothing to say", so a ferret is never held by a missing answer. */
export const FerretWorkRules = defineHook('ferret.work-rule', {
  mode: 'contribute',
  item: z.custom<FerretWorkRule>(isWorkRule, 'a work rule is { note(), handOver() }'),
});
