/**
 * THE MODEL A SESSION IS ACTUALLY RUNNING, read off the harness's own transcript.
 *
 * Ported from 4.x `observation.ts`. The evidence was already parsed and then dropped: Claude Code's parser puts
 * the model the provider SERVED (`message.model`) on every usage event, and Codex's emits a `settings` event
 * carrying the model it applied — and nothing wrote either into the session document. So the chip had one thing
 * left to show: the model the ferret was LAUNCHED with, which is a request, not a fact.
 *
 * TWO RULES, AND THEY ARE THE WHOLE MODULE.
 *
 *   * A CONFIGURED MODEL IS NEVER OBSERVED TRUTH. Nothing here reads the session configuration; an absent
 *     observation stays absent and the surface decides what to say about not knowing.
 *   * THE HARNESS'S STRING IS RECORDED VERBATIM, and nothing observed is ever cleared. A tail that carries no
 *     evidence (a rotated transcript, a tail too short) must not make a running ferret forget its model.
 *
 * The turn part runs it (the question part is not mounted), so it depends on nothing but the tail. Nothing here
 * imports zod: a lean session worker loads it.
 */

import type { SessionState } from '../../protocol/session.ts';
import type { TranscriptEvent } from '../peers/transcript.ts';

/** The harness-observed runtime, as the transcript last stated it. */
export interface ObservedModel {
  readonly model?: string;
  readonly reasoningEffort?: string;
  /** Whether fast mode is on, as the harness last stated it. */
  readonly fast?: boolean;
  /** The timestamp of the newest record that carried any of these. */
  readonly at?: string;
  /** The timestamp of the newest record that NAMED a model — the same one again included. */
  readonly modelAt?: string;
}

/** The durable fields an observation is compared against. */
export type ObservedFacts = Partial<
  Pick<
    SessionState,
    'observedModel' | 'observedModelAt' | 'observedModelEvidenceAt' | 'observedReasoningEffort' | 'observedFast'
  >
>;

/** What the writer applies: an observation, decided against the document under the session's lock. */
export interface RuntimePatch {
  readonly kind: 'runtime';
  readonly observed: ObservedModel;
}

/** A model Claude Code wrote without any model speaking: a harness-authored record, no evidence. */
const SYNTHETIC_MODEL = '<synthetic>';

/** An instant with an explicit offset that parses; anything else would make the session document unreadable. */
const INSTANT = /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/u;

const stated = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed;
};

const instant = (value: string | undefined): string | undefined => {
  const candidate = stated(value);
  return candidate !== undefined && INSTANT.test(candidate) && !Number.isNaN(Date.parse(candidate))
    ? candidate
    : undefined;
};

/** Codex's service tier: `priority` is fast and `default` is not; any other tier says nothing about it. */
const tierIsFast = (tier: string | undefined): boolean | undefined =>
  tier === 'priority' ? true : tier === 'default' ? false : undefined;

/**
 * Fold a transcript tail into the runtime it last showed. LAST EVIDENCE WINS, per field: a Codex settings record
 * may state a level without restating the model, so the fields are carried independently.
 */
export function projectObservedModel(events: readonly TranscriptEvent[]): ObservedModel {
  let model: string | undefined;
  let reasoningEffort: string | undefined;
  let fast: boolean | undefined;
  let at: string | undefined;
  let modelAt: string | undefined;
  for (const event of events) {
    let stateModel: string | undefined;
    let effort: string | undefined;
    let tier: boolean | undefined;
    if (event.kind === 'settings') {
      stateModel = stated(event.settings.model);
      effort = stated(event.settings.reasoningEffort);
      tier = tierIsFast(stated(event.settings.serviceTier));
    } else if (event.kind === 'usage') {
      stateModel = stated(event.usage.model);
      if (stateModel === SYNTHETIC_MODEL) stateModel = undefined;
    } else continue;
    if (stateModel === undefined && effort === undefined && tier === undefined) continue;
    if (stateModel !== undefined) {
      model = stateModel;
      modelAt = instant(event.timestamp) ?? modelAt;
    }
    if (effort !== undefined) reasoningEffort = effort;
    if (tier !== undefined) fast = tier;
    at = instant(event.timestamp) ?? at;
  }
  return {
    ...(model === undefined ? {} : { model }),
    ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
    ...(fast === undefined ? {} : { fast }),
    ...(at === undefined ? {} : { at }),
    ...(modelAt === undefined ? {} : { modelAt }),
  };
}

/** A level set in the pane by the harness's own command, and when. */
export interface SetEffort {
  readonly level: string;
  readonly at: string;
}

/** The newest level a command set in this tail, or nothing. One with no instant proves nothing: it may be older than the launch. */
export function projectSetEffort(events: readonly TranscriptEvent[]): SetEffort | undefined {
  const event = events.findLast(each => each.kind === 'settings' && stated(each.settings.setEffort) !== undefined);
  if (event?.kind !== 'settings') return undefined;
  const level = stated(event.settings.setEffort);
  const at = instant(event.timestamp);
  return level === undefined || at === undefined ? undefined : { level, at };
}

/**
 * The state patch an observation implies, or nothing at all. Empty when nothing is new, so a look does not
 * rewrite the document every tick; `observedModelAt` moves with the newest evidence of any field, and
 * `observedModelEvidenceAt` only with the newest record that NAMED a model (so a surface can tell a fresh report of the
 * same model from an old one, and from an effort-only record). Nothing is cleared.
 */
export function observedModelStatePatch(current: ObservedFacts, observed: ObservedModel): Partial<SessionState> {
  const model = observed.model ?? current.observedModel;
  const reasoningEffort = observed.reasoningEffort ?? current.observedReasoningEffort;
  const fast = observed.fast ?? current.observedFast;
  const at = observed.at ?? current.observedModelAt;
  const modelAt = observed.modelAt ?? current.observedModelEvidenceAt;
  if (
    model === current.observedModel &&
    reasoningEffort === current.observedReasoningEffort &&
    fast === current.observedFast &&
    at === current.observedModelAt &&
    modelAt === current.observedModelEvidenceAt
  )
    return {};
  return {
    ...(model === undefined ? {} : { observedModel: model }),
    ...(reasoningEffort === undefined ? {} : { observedReasoningEffort: reasoningEffort }),
    ...(fast === undefined ? {} : { observedFast: fast }),
    ...(at === undefined ? {} : { observedModelAt: at }),
    ...(modelAt === undefined ? {} : { observedModelEvidenceAt: modelAt }),
  };
}
