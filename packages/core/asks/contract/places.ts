import { defineHook, definePort } from '@ferretry/kernel/contract';
import { z } from 'zod';

/**
 * GENERAL PLACES: what any plugin may add to a task, a topic, an agenda item and a plan, without the owner of the page knowing what it is.
 *
 * Board, Agenda and Topics are read by many, and none of them imports the plugin that adds. Asks DECLARES the one hook (`places`), because it is
 * core and always there; a plugin contributes one {@link PlaceSource} and answers only the methods it has something for:
 *
 * 1. `tags`: a short word with a tap target, on the thing's row and on its page.
 * 2. `segment`: a part of its own on the thing's page; `planLines`: its lines in a task's plan. A line may be a DECISION, so that the owner's yes covers it.
 * 3. `border`: a part of the text a ferret starts with when it works on the thing, or reviews it.
 * 4. `says`: a sentence after the answer of a verb (`triage`, `spec`, `built`, `done`), and after the owner's yes (`approved`).
 *
 * THE RULES, for all four:
 * - The plugin keeps its own facts in its own file, by the id of the thing. Nothing of it is stored in a task, a topic or an item.
 * - Nothing to say is `undefined` (or an absent key). A source that is missing, throws, answers a wrong shape or is slower than
 *   {@link PLACE_LIMITS}`.waitMs` counts as nothing to say: never an error for the reader, never a longer wait. So a place is no lock: what must
 *   never be missed is not built on it.
 * - No plugin on = every page, plan, start text and answer word for word as without this file.
 * - Every text is one the owner or a ferret reads as it stands: plain words, no Markdown (a mark is drawn as the character it is).
 * - A source is asked again at each read: it holds its answer ready, and reads no network for it.
 */

/** The most each part may be. A part over its limit is dropped whole, never cut: half a sentence can say the opposite. */
export const PLACE_LIMITS = {
  /** How long a reader waits for all sources together. */
  waitMs: 200,
  /** Things asked for in one call (a page of rows). */
  things: 200,
  tagText: 24,
  tagMeans: 120,
  segmentTitle: 40,
  segmentLines: 12,
  planLines: 6,
  line: 300,
  says: 300,
  /** One plugin's border text, and all of them together, in UTF-8 bytes. Past the total a whole text is left out, the last in order first. */
  borderBytes: 1_200,
  bordersBytes: 3_600,
} as const;

/** What can wear a place. A plan is no thing of its own: it belongs to a `task`. */
export const PlaceKindSchema = z.enum(['task', 'topic', 'item']);
export type PlaceKind = z.infer<typeof PlaceKindSchema>;

/** One thing, named as its owner names it: a task by `F12`, a topic and an agenda item by `A3`. */
export const PlaceThingSchema = z.strictObject({
  kind: PlaceKindSchema,
  id: z.string().regex(/^[A-Z][1-9][0-9]{0,14}$/u, 'a thing is named by a letter and a number, like F12'),
  /** The project it is filed under, when its owner knows one. */
  project: z.string().min(1).max(200).optional(),
});
export type PlaceThing = z.infer<typeof PlaceThingSchema>;

/** One line of text: no line break, no other control character, no spaces at its ends. */
const oneLine = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^(?!\s)[^\p{Cc}\p{Zl}\p{Zp}]*(?<!\s)$/u, 'one line of text');

/** An address inside the app (`/projects/shop/parts/orders`), never one that leaves it. */
export const PlaceAddressSchema = z
  .string()
  .max(300)
  .regex(/^\/(?![/\\])[^\s\\\p{Cc}]*$/u, 'an address inside the app starts with one /');

/** A tag: a short word ("Orders"). A tap opens `opens`; without it, the plugin's segment on the thing's page. */
export const PlaceTagSchema = z.strictObject({
  text: oneLine(PLACE_LIMITS.tagText),
  /** The whole sentence, for a screen reader and the hint: "Belongs to the part Orders". */
  means: oneLine(PLACE_LIMITS.tagMeans),
  opens: PlaceAddressSchema.optional(),
});
export type PlaceTag = z.infer<typeof PlaceTagSchema>;

export const PlaceLineSchema = z.strictObject({
  text: oneLine(PLACE_LIMITS.line),
  opens: PlaceAddressSchema.optional(),
});
export type PlaceLine = z.infer<typeof PlaceLineSchema>;

/** A part of its own on the thing's page: a title and its lines. It has no buttons: an act belongs to the plugin's own page, which a line opens. */
export const PlaceSegmentSchema = z.strictObject({
  title: oneLine(PLACE_LIMITS.segmentTitle),
  lines: z.array(PlaceLineSchema).min(1).max(PLACE_LIMITS.segmentLines),
});
export type PlaceSegment = z.infer<typeof PlaceSegmentSchema>;

/**
 * One line in a task's plan. `decision: true`: it is a decision the owner has not made. It then stands among the plan's new decisions and
 * brings the plan to the owner exactly as a decision written in the plan does, so a yes to the plan is a yes to it.
 */
export const PlacePlanLineSchema = z.strictObject({
  text: oneLine(PLACE_LIMITS.line),
  decision: z.literal(true).optional(),
});
export type PlacePlanLine = z.infer<typeof PlacePlanLineSchema>;

/** The plan as it is being written: the version this text becomes. A source reads its own section of it, if it asks for one. */
export interface PlacePlan {
  readonly task: PlaceThing;
  readonly version: number;
  readonly markdown: string;
}

/** Who starts: the ferret that works on the thing, or the one that reviews the work. */
export const PlaceBorderForSchema = z.enum(['work', 'review']);
export type PlaceBorderFor = z.infer<typeof PlaceBorderForSchema>;

/** The border text: whole lines a ferret reads at its start, after the task's own words. */
export const PlaceBorderSchema = z
  .string()
  .refine(text => text.trim() !== '' && text.isWellFormed(), 'a border text has words')
  .refine(
    text => new TextEncoder().encode(text).length <= PLACE_LIMITS.borderBytes,
    `a border text is at most ${String(PLACE_LIMITS.borderBytes)} bytes`,
  );

/**
 * The verbs whose answer takes a sentence: `fy task triage`, `fy task spec`, `fy task stage … built` and `… done`; and `approved`, the owner's yes to
 * a plan, whoever gave it and wherever. That sentence stands at the end of the line the Board sends the task's own ferret.
 */
export const PlaceVerbSchema = z.enum(['triage', 'spec', 'approved', 'built', 'done']);
export type PlaceVerb = z.infer<typeof PlaceVerbSchema>;

/** A verb that has just SUCCEEDED: the write landed, so a sentence can neither stop nor change it. */
export interface PlaceSaid {
  readonly verb: PlaceVerb;
  readonly task: PlaceThing;
  /**
   * Where the task stands after the write (`spec`, `work`, `built` …). At `spec`: the plan waits for the owner's yes, or (at `approved`) the task
   * still waits for another one.
   */
  readonly stage: string;
  /** The ferret that reads the sentence: the one that called the verb, at `approved` the task's own; absent when the owner reads it. */
  readonly ferret?: string;
}

export const PlaceSentenceSchema = oneLine(PLACE_LIMITS.says);

/** What a plugin contributes to `places`. Its contribution's id names it everywhere; use the plugin's own id. */
export interface PlaceSource {
  /** The tag of each thing that has one, by {@link placeKey}: ONE call for a whole page of rows. */
  tags?(things: readonly PlaceThing[]): Promise<ReadonlyMap<string, PlaceTag>>;
  segment?(thing: PlaceThing): Promise<PlaceSegment | undefined>;
  /**
   * Asked once, while the version is written, and stored in the plan's own text. What it answers then is what the owner reads and says yes to;
   * another answer is heard at the next version.
   */
  planLines?(plan: PlacePlan): Promise<readonly PlacePlanLine[]>;
  border?(thing: PlaceThing, reader: PlaceBorderFor): Promise<string | undefined>;
  says?(said: PlaceSaid): Promise<string | undefined>;
}

/** The key of a thing in a map: `task:F12`. */
export const placeKey = (thing: Pick<PlaceThing, 'kind' | 'id'>): string => `${thing.kind}:${thing.id}`;

/** Every plugin that adds something to a task, a topic, an item or a plan, in the order of their contributions. */
export const Places = defineHook('places', { mode: 'contribute', item: z.custom<PlaceSource>() });

/** A part as a page, a plan or a verb shows it: with the plugin it comes from (`by`, the id of its contribution). */
export type ShownTag = PlaceTag & { readonly by: string };
export type ShownSegment = PlaceSegment & { readonly by: string };
export type ShownPlanLine = PlacePlanLine & { readonly by: string };

/** What Board, Agenda and Topics read the places through. No call throws, and none waits longer than `PLACE_LIMITS.waitMs`. */
export interface PlacesApi {
  /** The tags of each thing that has any, by {@link placeKey}; things past `PLACE_LIMITS.things` are not asked for. */
  tags(things: readonly PlaceThing[]): Promise<ReadonlyMap<string, readonly ShownTag[]>>;
  segments(thing: PlaceThing): Promise<readonly ShownSegment[]>;
  planLines(plan: PlacePlan): Promise<readonly ShownPlanLine[]>;
  /** Every plugin's border text as one, within `PLACE_LIMITS.bordersBytes`; `undefined` when there is none. */
  border(thing: PlaceThing, reader: PlaceBorderFor): Promise<string | undefined>;
  says(said: PlaceSaid): Promise<readonly string[]>;
}
export const PlacesPort = definePort<PlacesApi>('asks.places');

/**
 * What the pages read, from two routes of their own: no answer of Board, Agenda or Topics gets a field, so a page opened before an update reads
 * them as ever. Read loosely (a newer daemon may say more).
 *
 * - `GET /v1/places/tags?on=task:F12&on=topic:A3`: the tags of a page of rows; a thing with none is absent.
 * - `GET /v1/places/:kind/:id`: one thing's tags and segments.
 */
export const PlaceTagsAnswerSchema = z.object({
  tags: z.record(z.string(), z.array(z.object({ ...PlaceTagSchema.shape, by: z.string() }))),
});
export type PlaceTagsAnswer = z.infer<typeof PlaceTagsAnswerSchema>;
export const PlacesOfAnswerSchema = z.object({
  tags: z.array(z.object({ ...PlaceTagSchema.shape, by: z.string() })),
  segments: z.array(
    z.object({
      title: PlaceSegmentSchema.shape.title,
      lines: z.array(z.object(PlaceLineSchema.shape)),
      by: z.string(),
    }),
  ),
});
export type PlacesOfAnswer = z.infer<typeof PlacesOfAnswerSchema>;
