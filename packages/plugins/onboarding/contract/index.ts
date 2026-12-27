/**
 * @ferretry/plugin-onboarding/contract — wire schemas, port + token, events, state, words.
 * Onboarding lists the steps every plugin declared in its manifest (the post-build snapshot) and remembers where each
 * stands (§6.1). It offers no hook: a step's live check is a route its owning plugin declares, which the app calls.
 */
import { defineEvent, definePort, defineState, type Word } from '@ferretry/kernel/contract';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { ToolWaySchema } from './tools.ts';
import {
  type OnboardingView,
  ProgressSchema,
  type StepAnswerRequest,
  StepIdSchema,
  StepPluginSchema,
  type StepView,
} from './wire.ts';

export * from './endpoints.ts';
export * from './wire.ts';
export * from './mcp-first-run.ts';
export * from './mcp-setup.ts';
export * from './host-tools.ts';
export * from './tools.ts';
export * from './slots.ts';
export * from './step-host.ts';

export const ONBOARDING_WORDS: readonly Word[] = [
  { word: 'step', means: 'one thing the first run does: find, ask or leave for later', insteadOf: [] },
];

// ─── port ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface OnboardingApi {
  /** The steps in order, from the snapshot, with where each stands. */
  view(): Promise<OnboardingView>;
  /** Records how the owner (or the app, after a step's live check) answered. */
  answer(plugin: string, step: string, answer: StepAnswerRequest): Promise<StepView | undefined>;
  reset(): Promise<void>;
}
export const OnboardingPort = definePort<OnboardingApi>('onboarding');
export const ONBOARDING_READ_MODELS = ['view'] as const;

// ─── events ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** A step's state changed (after its write): every open first-run screen redraws. */
export const OnboardingChanged = defineEvent(
  'onboarding.changed',
  z.strictObject({ plugin: StepPluginSchema, step: StepIdSchema }),
);

// ─── state (§9.2) ────────────────────────────────────────────────────────────────────────────────────────────────

export const ONBOARDING_PROGRESS = defineState({
  name: 'progress',
  path: 'progress.json',
  store: 'json',
  format: 1,
  schema: ProgressSchema,
});

/**
 * `state/onboarding/nix.json`: the note "Ferretry installed Nix" (when, which version, began or done) and the person's own choice (the tick box).
 * Words for the page only: the note NEVER allows a deletion (root's own look at the start of a run decides that), and no stored file
 * changes its form.
 */
export const NixNoteSchema = z.strictObject({
  format: z.literal(1),
  installed: z
    .strictObject({ at: InstantSchema, version: z.string().min(1), state: z.enum(['began', 'done']) })
    .optional(),
  chosen: ToolWaySchema.optional(),
});
export type NixNote = z.infer<typeof NixNoteSchema>;
export const EMPTY_NIX_NOTE: NixNote = { format: 1 };

export const ONBOARDING_NIX = defineState({
  name: 'nix',
  path: 'nix.json',
  store: 'json',
  format: 1,
  schema: NixNoteSchema,
});

// ─── audit kinds ─────────────────────────────────────────────────────────────────────────────────────────────────

export const ONBOARDING_AUDIT = {
  reset: 'fleet.configured:onboarding-reset',
  tools: 'fleet.configured:tools-install',
} as const;
