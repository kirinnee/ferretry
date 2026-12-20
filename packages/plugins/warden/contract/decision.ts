/**
 * THE DECISION PORT: one hosted yes/no question the Warden already pays for, offered to the plugins that need a second
 * opinion. A caller hands over the text to judge and says what "wake" would mean; it gets back a verdict and how sure the
 * model was, or `null` when there is NO ANSWER — never configured, no key, over the hour's allowance, the call failed, the
 * answer was unreadable, or it was below the confidence the Warden hands on at. A caller treats `null` as doubt.
 *
 * The Warden owns the key, the network grant and the spend; a caller never sees any of them. The text it sends is masked by
 * the Warden before it leaves the machine, and bounded.
 *
 * `decide` is the decision API. `decideCheap` is the cheap model behind the same wire (a smaller model on the same
 * provider, named by `decisionApi.cheapModel`); the caller asks it only after the API gave no answer it could use.
 */
import { definePort } from '@ferretry/kernel/contract';
import { z } from 'zod';

/** What the question is about. Closed: a new caller adds its word here, with the Warden's say. */
export const DecisionCaseSchema = z.enum(['watch', 'command']);
export type DecisionCase = z.infer<typeof DecisionCaseSchema>;

/** The longest text a decision reads (the daemon keeps the TAIL, where a log's trouble lands). */
export const MAX_DECISION_TEXT = 16 * 1024;

const Scalar = z.union([z.string().max(200), z.number().finite(), z.boolean()]);

export const DecisionRequestSchema = z.strictObject({
  case: DecisionCaseSchema,
  /** The reading to judge: untrusted text from outside. */
  text: z.string().max(MAX_DECISION_TEXT),
  context: z.strictObject({
    /** The yes/no question, written by the caller, in which "yes" means wake. */
    question: z.string().min(1).max(500),
    /** Counts, kinds and flags that help the judgement. Scalars only. */
    facts: z
      .record(z.string().min(1).max(64), Scalar)
      .refine(facts => Object.keys(facts).length <= 32, 'at most 32 facts'),
  }),
});
export type DecisionRequest = z.infer<typeof DecisionRequestSchema>;

export const DecisionAnswerSchema = z.strictObject({
  verdict: z.enum(['wake', 'quiet']),
  confidence: z.number().min(0).max(1),
});
export type DecisionAnswer = z.infer<typeof DecisionAnswerSchema>;

export interface DecisionApi {
  decide(request: DecisionRequest): Promise<DecisionAnswer | null>;
  decideCheap(request: DecisionRequest): Promise<DecisionAnswer | null>;
}
export const DecisionPort = definePort<DecisionApi>('decisions');
