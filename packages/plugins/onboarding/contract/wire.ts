/**
 * Onboarding's wire schemas. The first-run flow is NEW as a plugin in 5.0 (today it is `fleet setup scan` and the
 * app's onboarding feature); the shapes follow design §4.12 and §6.1: every step is find / ask / later, and everything
 * is "find before asking, ask only what the next step needs, leave the rest for first use".
 *
 * A step is manifest metadata (`manifest.onboarding`: id, title, order) read from the post-build snapshot. Its live check
 * is a route the OWNING plugin declares and the app calls; this plugin records only where each step stands.
 */
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';

/** A step is `<plugin>:<id>`; the plugin is the one whose manifest declared it. */
export const StepPluginSchema = z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/);
export const StepIdSchema = z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/);

/**
 * Where one step stands for this owner. `pending` not looked at; `found` its live check (a route the owning plugin
 * declares, called by the app) saw it is already done; `later` left for its first use; `done` answered; `skipped` the
 * owner declined.
 */
export const StepStateSchema = z.enum(['pending', 'found', 'later', 'done', 'skipped']);
export type StepState = z.infer<typeof StepStateSchema>;

/**
 * Which half a step configures: `daemon` (the machine; answered through this plugin's route) or `client` (this browser;
 * answered on the device's ledger, never on the daemon). A step with no `side` (a snapshot from before r10) is `daemon`.
 */
export const StepSideSchema = z.enum(['daemon', 'client']);
export type StepSide = z.infer<typeof StepSideSchema>;
/** The side a step is on, with the old-snapshot default. */
export const sideOf = (step: { readonly side?: StepSide | undefined }): StepSide => step.side ?? 'daemon';

export const StepViewSchema = z.strictObject({
  plugin: StepPluginSchema,
  id: StepIdSchema,
  title: z.string().min(1),
  /** As a manifest declares it: any number, so a step can be placed between two others. */
  order: z.number(),
  side: StepSideSchema.optional(),
  /** The progress bar's segment title; absent means the plugin's own title. */
  group: z.string().min(1).optional(),
  /** The step's page is written against `StepHost`; absent means a legacy page (no loading cover). */
  stepHost: z.literal(true).optional(),
  /** `false`: the flow never draws a page for this step; its own default answers it at the closing page (`OnboardingDecl.asked`). */
  asked: z.literal(false).optional(),
  state: StepStateSchema,
  at: InstantSchema.optional(),
  /**
   * With `found`: what was found is the terminal's own sign-in, linked rather than made for Ferretry. The step's live
   * check says so when it records the answer, so the fact stays with the check that saw it (the plugin that owns the
   * step), and no screen names a plugin to know it.
   */
  linked: z.literal(true).optional(),
});
export type StepView = z.infer<typeof StepViewSchema>;

/**
 * One harness installed on this machine, as the Ferrets registry knows it (`FerretsApi.harnesses` and the display name of
 * `harnessFacts`). The key is the harness plugin's own id: the "Which AI?" page lists these and the flow passes over the pages
 * of the ones left out.
 */
export const HarnessViewSchema = z.strictObject({
  key: z.string().min(1),
  label: z.string().min(1),
  /**
   * The login kinds the harness can spend (`Harness.accepts`: `anthropic`, `openai`, `api-key`, `proxy`, `endpoint`); empty when it
   * takes none through Ferretry (Antigravity signs in to Google itself). Absent from a reader's fixture, never from the daemon.
   */
  accepts: z.array(z.string().min(1)).optional(),
  /**
   * The one sentence a sign-in the harness refuses is refused with (the built-in Ferretry agent: Claude Pro and Max sign-ins only work in
   * Claude Code). Absent for every tool that takes every kind of login. The daemon reads it from the harness's own contract; the page
   * shows it word for word and never writes one.
   */
  subscriptionRefusal: z.string().min(1).optional(),
  /**
   * The built-in Ferretry agent's own facts, for the harness keys that are it (absent for every other tool): which mode this key runs and
   * the contract's strong-model list as `RegExp` sources, so the page asks "is the chosen model strong?" without retyping the list
   * (the app half cannot import the harness contract). The daemon reads both from that contract; the page tests a model, never writes a pattern.
   */
  builtin: z
    .strictObject({
      mode: z.enum(['free', 'strict']),
      strongModels: z.array(z.strictObject({ source: z.string().min(1), flags: z.string() })),
    })
    .optional(),
  /**
   * `'machine'`: the tool's own CLI holds its sign-in for the whole machine (`HarnessRuntimeDescriptor.signIn`), so Ferretry holds
   * no credential and Sign in only tells the person which command to run. Absent for every other tool.
   */
  signIn: z.literal('machine').optional(),
  /**
   * For a tool whose own CLI holds the sign-in: whether it is signed in on this machine, by a look that spends nothing and never
   * carries an account, a path or an address (`yes` / `no` / `unknown`: it cannot say, e.g. a keyring). Absent: no look was possible or it was slow.
   */
  signedIn: z.enum(['yes', 'no', 'unknown']).optional(),
  /** The tool's own plugin signs in from the app (its `sign-in` panel, `HarnessRuntimeDescriptor.ownSignIn`), whether its ferrets spend that sign-in or a key now. */
  ownSignIn: z.literal(true).optional(),
  /**
   * Whether the tool is on this machine, from its own cached `discover()` (never taken on this request). ABSENT means "still
   * checking": the first answer after the daemon starts the read, and a later one carries it. `found: true` names the
   * version; `found: false` carries the harness's own sentence (Antigravity: how to get it); that sentence may name the binary's path (claude-code and codex do), as the same reason already does on `GET /v1/runtimes` under the same `fleet.use` gate.
   */
  install: z
    .discriminatedUnion('found', [
      z.strictObject({ found: z.literal(true), version: z.string().min(1).max(64) }),
      z.strictObject({ found: z.literal(false), reason: z.string().min(1).max(300) }),
    ])
    .optional(),
});
export type HarnessView = z.infer<typeof HarnessViewSchema>;

/** `GET /v1/onboarding`. */
export const OnboardingViewSchema = z.strictObject({
  steps: z.array(StepViewSchema),
  /**
   * The harnesses installed on this machine, in registry order. Absent when none is known (Ferrets off), like every other optional
   * field of this view, so a reader older than this field still parses a view that does not need it.
   */
  harnesses: z.array(HarnessViewSchema).optional(),
  /** Every step is found, done, later or skipped (none pending). */
  complete: z.boolean(),
  /**
   * True when Runtimes `list()` names at least one runtime: v4's "a runtime exists", counted through `list()`. v4
   * counted every runtime key; a runtime `list()` leaves out (an unknown harness, or every login-derived one while
   * Logins is unreadable) does not count here (a declared GAP). False when Runtimes is off or cannot be read. It is the
   * machine's fact, not a step answer: a machine set up without `fy onboard` has every step `pending` and is still
   * set up.
   */
  setUp: z.boolean(),
});
export type OnboardingView = z.infer<typeof OnboardingViewSchema>;

/** `POST /v1/onboarding/steps/:plugin/:stepId`: record how the owner answered. Grants nothing by itself. */
export const StepAnswerRequestSchema = z
  .strictObject({
    state: z.enum(['found', 'done', 'later', 'skipped']),
    /** Only a `found` answer can be a linked sign-in (see {@link StepViewSchema}). */
    linked: z.literal(true).optional(),
  })
  .refine(answer => answer.linked === undefined || answer.state === 'found', {
    message: 'only a found step can be a linked sign-in',
  });
export type StepAnswerRequest = z.infer<typeof StepAnswerRequestSchema>;

/** `state/onboarding/progress.json`. */
export const ProgressSchema = z.strictObject({
  format: z.literal(1),
  steps: z.record(
    z.string(),
    z.strictObject({ state: StepStateSchema, at: InstantSchema, linked: z.literal(true).optional() }),
  ),
});
export type Progress = z.infer<typeof ProgressSchema>;

export const ONBOARDING_CODES = {
  unknownStep: 'onboarding_unknown_step',
  toolsRefused: 'onboarding_tools_refused',
} as const;

/** The daemon refused an answer because it knows no such step (its plugin was turned off meanwhile). */
export const isUnknownStep = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === ONBOARDING_CODES.unknownStep;
