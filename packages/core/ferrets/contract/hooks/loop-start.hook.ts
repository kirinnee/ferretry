import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';

/** Daemon-owned membership. Not accepted from an HTTP start, options, config, or a transcript. */
export const LoopRunMembershipSchema = z.strictObject({
  // Any board task: a feature, bug, infra task or chore. The same shape as FERRET_TASK_ID_PATTERN (ids.ts imports this file, so it cannot be imported back; a row pins that the two agree).
  task: z.string().regex(/^[BFIC][1-9][0-9]{0,8}$/u),
  generation: z.number().int().positive(),
  /** The home that owns the run; supplied by Ferrets from its own stamp, never an HTTP request. */
  home: z.string().min(1).max(256).optional(),
});
export type LoopRunMembership = z.infer<typeof LoopRunMembershipSchema>;
export const LOOP_START_KEY = 'loops';
export const LOOP_START_DEADLINE_MS = 5_000;

export interface LoopStartInput {
  readonly ferret: string;
  readonly run: LoopRunMembership;
  readonly by: 'start' | 'resume';
  /** Root role's stored intent; helpers are owned by their own pre-minted ferret id. */
  readonly intent?: string;
  readonly signal: AbortSignal;
}
export interface LoopMoneyRefusal {
  readonly kind: 'later' | 'unknown' | 'needs-yes';
  readonly scope?: 'run' | 'task-day' | 'project-day' | 'machine-day';
  readonly laterAtMs?: number;
  /** The door's own word that this refusal passes by itself (only other ferrets' reserves fill the limit): a waiting start stays in the line. */
  readonly passes?: true;
}
export type LoopStartAnswer =
  | { readonly allow: true; readonly outside?: true }
  | { readonly allow: false; readonly sentence: string; readonly refusal?: LoopMoneyRefusal };
export interface LoopStartSource {
  admit(input: LoopStartInput): Promise<LoopStartAnswer>;
  /** A start refused before its record existed releases only its own admission. */
  release?(ferret: string, run: LoopRunMembership): Promise<void>;
  /** Explicit damaged-stamp repair only. A member row always uses its task/version/amount route. */
  membership?(ferret: string, signal: AbortSignal): Promise<'known' | 'none'>;
}

/** Asked only for stamped records: an absent/failed Loops can never block an unrelated start. */
export const LoopStart = defineHook('loop.start', {
  mode: 'provide',
  key: z.literal(LOOP_START_KEY),
  value: z.custom<LoopStartSource>(),
  takers: ['loops'],
});
