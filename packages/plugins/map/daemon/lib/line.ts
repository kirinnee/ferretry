/**
 * ONE LINE OF THE MAP, before it is words: what the thing is, its name, where it stands, its next step, whom it waits for and when it moved last.
 * A source answers lines; only `words.ts` turns them into text, so every kind is cut, marked and shortened by one rule.
 */

export const MAP_KINDS = [
  'RULE',
  'TASK',
  'TOPIC',
  'ITEM',
  'OWED',
  'JOB',
  'HELPER',
  'BRANCH',
  'NOTE',
  'ASSIGNED',
] as const;
export type MapKind = (typeof MAP_KINDS)[number];

/** A step a ferret (or the Board's own status) named, and the day it was written when that is known. */
export interface NextStep {
  readonly text: string;
  /** Epoch ms. */
  readonly at?: number;
}

export interface MapLine {
  /** What its step or its end is kept under, where that is not `id`: a ferret's id, a job's. Never printed. */
  readonly key?: string;
  /** How it is opened by a command: `F12`, `T4`, a name. Absent where the words are all there is. */
  readonly id?: string;
  readonly name: string;
  /** Where it stands, in order: `doing`, `running since 4:02 PM`. */
  readonly state?: readonly string[];
  readonly waits?: string;
  /** `null`: this thing should have a next step and nobody named one. Absent: none is expected. */
  readonly next?: NextStep | null;
  /** A helper that ended: its line can be put away. */
  readonly ended?: true;
  /** When the thing changed last, epoch ms. */
  readonly touched?: number;
  /** It can go quiet (a topic): with nothing new for a day it says since when. */
  readonly canRest?: true;
}

/** What one source knows now. `more`: things it counts and does not list, as one sentence. */
export interface MapSection {
  readonly kind: MapKind;
  readonly lines: readonly MapLine[];
  readonly more?: string;
  /** There are more lines than these, so a thing that is not among them can still be there. */
  readonly cut?: true;
}

/** A rule of the owner, whole. It is never shortened, so it is no {@link MapLine}. */
export interface MapRule {
  readonly id: string;
  readonly words: string;
  readonly inForce: boolean;
}

/** A kind that is on and did not answer: named on the map, which is then never complete. */
export interface MapMissing {
  readonly kind: MapKind;
  readonly why: string;
}

export interface MapContent {
  readonly ferret: string;
  /** Epoch ms of the build. */
  readonly at: number;
  readonly rules: readonly MapRule[] | undefined;
  readonly sections: readonly MapSection[];
  readonly missing: readonly MapMissing[];
}
