import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';

/**
 * What a start that asked Ferretry to choose (`fy new --auto`, or a POST with `auto: true` and no runtime) tells the one
 * plugin that chooses: ONLY what the caller named, so the choice can never override it. A named login never gets here
 * (the start refuses `--login` with `--auto` before it asks).
 */
export interface StartChooseInput {
  /** Who asked for the start (the start's own `by`). */
  readonly by: string;
  /** The lead the helper is for, when it is a helper. */
  readonly parent?: string;
  /** The model the caller named (`--model`): only offers of this model are chosen from. */
  readonly model?: string;
  /** The harness the caller named (`--harness`): only offers on it are chosen from. */
  readonly harness?: string;
  /** The effort the caller named (`--effort`): it stays the caller's. */
  readonly effort?: string;
}

/**
 * The answer: the runtime, model and effort to start on, said by NAME (the start then runs exactly as if the caller had
 * named them, so every later check judges them as a named start), and why in plain words; or a plain sentence saying why
 * nothing could be chosen.
 */
export interface StartCandidate {
  readonly runtime: string;
  readonly model: string;
  readonly effort?: string;
  /** One line for the person who started it: what was chosen, on which runtime, and why. */
  readonly why: string;
}

export type StartChoice =
  | (StartCandidate & {
      readonly ok: true;
      /**
       * The NEXT named models, in the prompt's order, each model once. The start tries one only when the one before it was refused
       * for a reason about the RUNTIME (no quota, a login that needs signing in, a model not offered) and nothing was written or
       * launched: never a second ferret from one press.
       */
      readonly alternatives?: readonly StartCandidate[];
    })
  | { readonly ok: false; readonly sentence: string };

/**
 * What is SHOWN before a `--auto` start: one sentence made from the same reading the choice is made from, so the first name
 * in it is the one that starts (`Auto will use A, then B. Never: C.`; with nothing ready `Auto finds no ready model.`). It
 * reads only and writes nothing; the start decides anew and says what really started.
 */
export interface StartPreview {
  readonly ready: boolean;
  readonly sentence: string;
  /** Nobody could say: `ready` then means nothing, and the start goes on to decide for itself. */
  readonly unknown?: true;
}

/** The plugin's side of `start.choose`. */
export interface StartChooser {
  choose(input: StartChooseInput): Promise<StartChoice>;
  preview(input: StartChooseInput): Promise<StartPreview>;
}

/** The one key `start.choose` is provided under: the choice has exactly one owner. */
export const START_CHOOSE_KEY = 'packs';

/**
 * Which runtime, model and effort a `--auto` start runs on. Packs alone answers (the routing prompt's order is its
 * `automaticOrder`: one owner, never written twice). With no provider the start is REFUSED, never put on the machine's
 * default runtime. Bounded by `RUNTIME_START_DEADLINE_MS` like the other start-time answers.
 */
export const StartChoose = defineHook('start.choose', {
  mode: 'provide',
  key: z.literal(START_CHOOSE_KEY),
  value: z.custom<StartChooser>(),
  takers: ['packs'],
});
