/**
 * THE FACTS A CARD KEEPS ABOUT ITS OWN HISTORY. A read carries only a WINDOW of a card's events (its newest structural
 * ones and its newest few), so a decision must never be derived by walking history: the event that set the fact may be
 * outside the window. Each fact is instead kept ON the card and moved forward by {@link applyEvent} in the same
 * transaction as the event that changes it (the store folds the events a write adds into the facts it loaded).
 *
 * | fact               | set by                                           | kept in                              |
 * | ------------------ | ------------------------------------------------ | ------------------------------------ |
 * | `unfiledOnPurpose` | refiled to Unfiled by a person or a ferret       | the card body                        |
 * | `claims`           | file-claimed (cleared by file-released)          | `card_links` `file` rows, `state_at` |
 * | `released`         | undepended, or unblocked with `waives`           | `card_links` `undepended` rows       |
 * | `claimWaits`       | a SHIP wait the daemon wrote, no override        | `card_links` `depends` rows, `state` |
 * | `askedAt`          | the Board's line {@link askedAtNote}             | `card_links` `asked-at` row, `state_at` |
 * | `topicAt`          | its {@link putOnNote} or {@link movedOnNote}     | `card_links` `topic-at` row, `state_at` |
 * | `topicNamed`       | {@link namedOnNote}; any other such line ends it | the same row, `state`                  |
 * | `leaveAt`          | {@link leaveNote}; ended by a move back before work | `card_links` `leave-at` row, `state_at` |
 * | `merge`, `closedAt` | the Board's lines of a merge and a close ({@link pullFactsAfter}); ended by a move made by hand, a close also by the next linked one | `card_links` `merge-at` (`state`: what came of it) and `closed-at` rows |
 *
 * A fact new since a release stands in `card_links`, never in the body: {@link CardFactsSchema} is strict, so the program before would refuse the
 * whole task, and it reads only the kinds of rows it knows.
 *
 * Pure: no clock, no database. A leaf beside the schemas, so the store, the actions and the test builders share one fold.
 */
import { z } from 'zod';
import { BoardInstantSchema, CardRefSchema, type TaskRef, UNFILED_PROJECT_ID } from './refs.ts';
import type { TaskEvent } from './wire.ts';
import { isShipWait } from './work-blocks.ts';
import { MergeFactSchema, pullFactsAfter } from './work/merge-story.ts';
import { CARD_PHASES } from './work/phases.ts';

/** The `card_links.state` of a `topic-at` row whose topic the owner named. */
export const TOPIC_NAMED_STATE = 'named';
/** The `card_links.state` of a `depends` row the daemon wrote when a claim queued the card. */
export const CLAIM_WAIT_STATE = 'claim';

const ASKED_AT = 'the work was asked for at ';
/** The Board's line in the story that says from when on the owner's words are about this work, and not about the question before it. */
export const askedAtNote = (at: string): string => `${ASKED_AT}${at}`;
const PUT_ON = 'put on the topic ';
/** The Board's line in the story of a task that was put on a topic at its triage. `topic`: as people read it (`#T12`). */
export const putOnNote = (topic: string): string => `${PUT_ON}${topic} at its triage`;
const NAMED = ', which the owner named';
/** The same line where the topic is one its ferret did not raise: the owner's own message named it. */
export const namedOnNote = (topic: string): string => `${putOnNote(topic)}${NAMED}`;
/** The same line for a task that was moved there from another topic. */
export const movedOnNote = (topic: string): string => `${PUT_ON}${topic} by a move`;

/** How much of the owner's sentence the story shows. */
const MAX_LEAVE = 1_000;
const LEAVE_TAKEN = "the owner's own words, taken as his leave to begin without a plan:";
/** The Board's line once a task has begun on the owner's own "no plan": the sentence as it was written, so the owner sees what was taken for it. */
export const leaveNote = (leave: string): string => `${LEAVE_TAKEN} "${leave.slice(0, MAX_LEAVE)}"`;

export const CardFactsSchema = z.strictObject({
  /** Whether the card's last refile to Unfiled was a person's or a ferret's: it stays where it was put. */
  unfiledOnPurpose: z.boolean().default(false),
  /** Each held file path with the moment it was claimed (a path with none was claimed at creation). */
  claims: z.record(z.string().min(1), BoardInstantSchema).default({}),
  /** The waits a ferret took out on purpose (`fy task undepend`, or a typed unblock of a ship wait while the claims clashed: `waives`): they never block the merge again. */
  released: z.array(CardRefSchema).default([]),
  /** The dependencies the daemon wrote when a claim landed: the live clash order stands in for them. */
  claimWaits: z.array(CardRefSchema).default([]),
  /** From when on what the owner writes to the ferret is about this work; absent: from the start. */
  askedAt: BoardInstantSchema.optional(),
  /** When it was put on its topic, by its triage or by a move; absent: it was made there. */
  topicAt: BoardInstantSchema.optional(),
  /** It was put there because the owner named the topic, which its ferret did not raise. */
  topicNamed: z.literal(true).optional(),
  /** Since when it stands on the owner's own "no plan": a mark, so it is known however long the story gets. */
  leaveAt: BoardInstantSchema.optional(),
  /** Its pull requests were merged, and nobody has gone on from there by hand. */
  merge: MergeFactSchema.optional(),
  /** One of them was closed without a merge, and nobody has gone on since. */
  closedAt: BoardInstantSchema.optional(),
});
export type CardFacts = z.infer<typeof CardFactsSchema>;

/** A card with no history behind it yet. */
export const NO_FACTS: CardFacts = {
  unfiledOnPurpose: false,
  claims: {},
  released: [],
  claimWaits: [],
};

/** A card's facts; a card without them (one a test built by hand) has none. */
export const factsOf = (card: { readonly facts?: CardFacts | undefined }): CardFacts => card.facts ?? NO_FACTS;

/** The phases before work. */
const BEFORE_WORK: ReadonlySet<string> = new Set(CARD_PHASES.slice(0, CARD_PHASES.indexOf('work')));

const refKey = (ref: TaskRef): string => `${ref.machineId ?? ''}/${ref.id}`;
const without = (refs: readonly TaskRef[], ref: TaskRef): TaskRef[] =>
  refs.filter(each => refKey(each) !== refKey(ref));
const withRef = (refs: readonly TaskRef[], ref: TaskRef): TaskRef[] => [...without(refs, ref), ref];

/** Back before work, or with another plan, the owner's "no plan" is over. */
const withoutLeave = ({ leaveAt: _over, ...facts }: CardFacts): CardFacts => facts;

/** The facts after one more event. Total: an event that changes none returns the facts it was given. */
export function applyEvent(before: CardFacts, event: TaskEvent): CardFacts {
  const { merge, closedAt } = pullFactsAfter(before, event);
  if (merge === before.merge && closedAt === before.closedAt) return applied(before, event);
  const { merge: _merge, closedAt: _closedAt, ...rest } = before;
  return applied(
    { ...rest, ...(merge === undefined ? {} : { merge }), ...(closedAt === undefined ? {} : { closedAt }) },
    event,
  );
}

function applied(facts: CardFacts, event: TaskEvent): CardFacts {
  switch (event.type) {
    case 'refiled':
      return {
        ...facts,
        unfiledOnPurpose:
          event.toProject === UNFILED_PROJECT_ID ? event.actor.kind !== 'daemon' : facts.unfiledOnPurpose,
      };
    case 'file-claimed':
      return { ...facts, claims: { ...facts.claims, [event.path]: event.at } };
    case 'file-released': {
      const { [event.path]: _released, ...claims } = facts.claims;
      return { ...facts, claims };
    }
    case 'depended':
      // Only a ship wait is a claim-time wait (`shipped`, as the queue writes it): the daemon also keeps the `stack-after` wait a spec stands for, and that one is a block like any other.
      return {
        ...facts,
        claimWaits:
          event.actor.kind === 'daemon' && event.override === undefined && isShipWait(event.until)
            ? withRef(facts.claimWaits, event.task)
            : without(facts.claimWaits, event.task),
      };
    case 'undepended':
      // The daemon taking out its own claim wait (the claims no longer ask for it) is a retirement; only a person's undepend is a waiver.
      return {
        ...facts,
        released: event.actor.kind === 'daemon' ? facts.released : withRef(facts.released, event.task),
        claimWaits: without(facts.claimWaits, event.task),
      };
    case 'unblocked':
      // A typed unblock waives a clash ONLY when the event says so (`waives`: the freed wait was a ship wait AND the two tasks'
      // live claims clashed at that moment, decided when it was written): then it is a wait taken out on purpose, exactly as
      // `undepend` is, and the merge gate (which derives its clash waits from live claims and honours only this fact) must agree.
      // Any other unblock (another kind, no clash yet, one on the world) leaves the clash order alone. Folded on the flag alone.
      return event.waives !== true || event.on === undefined
        ? facts
        : {
            ...facts,
            released: withRef(facts.released, event.on),
            claimWaits: without(facts.claimWaits, event.on),
          };
    case 'note': {
      // Only the Board's own line sets a moment: a ferret's note with the same words is a note.
      if (event.actor.kind !== 'daemon') return facts;
      if (event.text.startsWith(PUT_ON)) {
        const { topicNamed: _before, ...rest } = facts;
        return { ...rest, topicAt: event.at, ...(event.text.endsWith(NAMED) ? { topicNamed: true as const } : {}) };
      }
      if (event.text.startsWith(LEAVE_TAKEN)) return { ...facts, leaveAt: event.at };
      const asked = event.text.startsWith(ASKED_AT)
        ? BoardInstantSchema.safeParse(event.text.slice(ASKED_AT.length))
        : undefined;
      return asked?.success === true ? { ...facts, askedAt: asked.data } : facts;
    }
    case 'staged':
      return BEFORE_WORK.has(event.to) ? withoutLeave(facts) : facts;
    case 'superseded':
      return withoutLeave(facts);
    default:
      return facts;
  }
}

/** The facts after these events, in order. */
export const applyEvents = (facts: CardFacts, events: readonly TaskEvent[]): CardFacts =>
  events.reduce(applyEvent, facts);

/** The facts the whole history gives (a card with its full history in hand). */
export const factsFromHistory = (history: readonly TaskEvent[]): CardFacts => applyEvents(NO_FACTS, history);
