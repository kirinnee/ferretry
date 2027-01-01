/**
 * BLOCK KINDS (Work 5.0, wiring E4): what a block is made of, as the board stores it.
 *
 * A block is `{ kind, on, freedBy, since }`. The KIND is an open set (any lowercase word, so `legal-review` needs no
 * release); the EVENT in `freedBy` is what frees it, and the board only knows a short closed list of events
 * ({@link CARD_BLOCK_EVENTS}: things that happen to ANOTHER task). A block that waits for the world (`on` is `null`) is
 * freed by a person writing `freedAt`; a block on a task whose `freedBy` is not a known event stays open the same way.
 *
 * Two homes, one meaning: a block on another task is a `depends` entry (`BoardDependency`, so "who waits on X" stays an
 * indexed lookup); every other block is a {@link NonCardBlock} in the task's `blocks` list. "Open" is never stored: it is
 * decided at read time from the target's facts (`daemon/lib/work/open.ts`), except `freedAt`, the one fact only a person knows.
 */
import { z } from 'zod';
import { BoardInstantSchema } from './refs.ts';

/** A kind or an event: a lowercase word with dashes (`build-after`, `legal-review`). */
export const BlockWordSchema = z
  .string()
  .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u, 'a lowercase word, dashes allowed (build-after)')
  .max(48);

export const BlockKindSchema = BlockWordSchema.describe('a block kind');
export type BlockKind = z.infer<typeof BlockKindSchema>;

/**
 * What a dependency waits for: a block KIND. `shipped` (the default) and `released` read as `build-after` and `release-after`;
 * any other kind is an open set.
 */
export type DependencyUntil = BlockKind;

/**
 * Things that can happen to a task another one waits for. This is the closed list the board can SEE; any other `freedBy`
 * is the block's own word and is freed by a person.
 */
export const CARD_BLOCK_EVENTS = ['approved', 'built', 'proven', 'done', 'released', 'merged'] as const;
export type CardBlockEvent = (typeof CARD_BLOCK_EVENTS)[number];

export const isCardBlockEvent = (event: string): event is CardBlockEvent =>
  (CARD_BLOCK_EVENTS as readonly string[]).includes(event);

/** The kinds a dependency written before block kinds existed (`until`) stands for. A read map: nothing is rewritten. */
export const STORED_UNTIL: Readonly<Record<string, BlockKind>> = {
  shipped: 'build-after',
  released: 'release-after',
};

/** The block kind a stored `until` reads as. OWN keys only: `constructor` is a kind of its own, not a method of an object. */
export const kindOfUntil = (until: string): BlockKind =>
  Object.hasOwn(STORED_UNTIL, until) ? (STORED_UNTIL[until] ?? until) : until;

/**
 * The event of a block that nothing on the board can see: a person frees it. It is no card event, so it can never collide
 * with one, and it keeps the block's label (its kind) apart from what frees it.
 */
export const BY_HAND_EVENT = 'by-hand';

/** The one kind and event the old external wait (`blocked: { on: 'external' }`) reads as. */
export const EXTERNAL_WAIT_KIND = 'someone-else';
export const EXTERNAL_WAIT_EVENT = 'outside-reply';

/** A task put aside until a time (`fy task snooze`): its lead is told at that time (`nudgeAt`), and goes on. */
export const SNOOZED_KIND = 'snoozed';

export const MAX_BLOCK_NOTE_LENGTH = 500;
export const MAX_NON_CARD_BLOCKS = 64;

/** What a block carries beyond its kind: a note, a date to nudge on, and when a person freed it. */
export const BlockExtrasShape = {
  /** When the block was put. A dependency written before it existed has none. */
  since: BoardInstantSchema.optional(),
  /** When a person freed it: the one fact the board cannot derive. A freed block is history, never deleted. */
  freedAt: BoardInstantSchema.optional(),
  note: z.string().trim().min(1).max(MAX_BLOCK_NOTE_LENGTH).optional(),
  /** When its lead is told, once, that this time has come and the block is still open. */
  nudgeAt: BoardInstantSchema.optional(),
} as const;

/** A block on the world, not on a task: a decision, an owner action, someone else, an event, access, an approval. */
export const NonCardBlockSchema = z.strictObject({
  kind: BlockKindSchema,
  on: z.null(),
  freedBy: BlockWordSchema,
  since: BoardInstantSchema,
  freedAt: BlockExtrasShape.freedAt,
  note: z.string().trim().min(1).max(MAX_BLOCK_NOTE_LENGTH),
  nudgeAt: BlockExtrasShape.nudgeAt,
});
export type NonCardBlock = z.infer<typeof NonCardBlockSchema>;

export const NonCardBlocksSchema = z.array(NonCardBlockSchema).max(MAX_NON_CARD_BLOCKS);

/** Whether a non-card block is still in the way. */
export const isNonCardOpen = (block: NonCardBlock): boolean => block.freedAt === undefined;

/** The old external wait as a typed block (a read map: nothing is rewritten until a write says so). */
export const externalWaitBlock = (task: {
  readonly blocked?: { readonly reason: string; readonly since: string } | null | undefined;
}): NonCardBlock | undefined =>
  task.blocked === null || task.blocked === undefined
    ? undefined
    : {
        kind: EXTERNAL_WAIT_KIND,
        on: null,
        freedBy: EXTERNAL_WAIT_EVENT,
        since: task.blocked.since,
        note: task.blocked.reason.slice(0, MAX_BLOCK_NOTE_LENGTH),
      };

/**
 * WHAT THE OWNER HAS NOT READ YET, kept as an entry of the task's own list: a result nobody told him, or words of his that reached no ferret
 * (`daemon/lib/work/one-road.ts`). It holds nothing back: no reader of the open blocks sees it, so a finished task stays finished and whatever waits on it goes on.
 * It only says that the task waits for him, until he read it on the task's page.
 */
export const UNREAD_KIND = 'unread-result';

/** The entry, while he has not read it. */
export const unreadOf = (task: {
  readonly worldBlocks?: readonly NonCardBlock[] | undefined;
}): NonCardBlock | undefined =>
  (task.worldBlocks ?? []).find(block => block.kind === UNREAD_KIND && isNonCardOpen(block));

/** How each line of the task's story begins that he is to read there. */
export const TO_READ_PREFIX = 'To read: ';

/** What he is to read, whole and in the order it was written: the daemon's own lines since the entry was put. */
export const toReadOf = (task: {
  readonly worldBlocks?: readonly NonCardBlock[] | undefined;
  readonly history: readonly {
    readonly type: string;
    readonly at: string;
    readonly actor: { readonly kind: string };
    readonly text?: string | undefined;
  }[];
}): readonly string[] => {
  const unread = unreadOf(task);
  if (unread === undefined) return [];
  return task.history.flatMap(({ type, at, actor, text }) =>
    type === 'note' && actor.kind === 'daemon' && at >= unread.since && text?.startsWith(TO_READ_PREFIX) === true
      ? [text.slice(TO_READ_PREFIX.length)]
      : [],
  );
};

/** The blocks of a task that wait on the world and are still open: the old external wait reads as `someone-else`. */
export const openNonCardBlocks = (task: {
  readonly blocked?: { readonly reason: string; readonly since: string } | null | undefined;
  readonly worldBlocks?: readonly NonCardBlock[] | undefined;
}): readonly NonCardBlock[] => {
  const external = externalWaitBlock(task);
  return [
    ...(external === undefined ? [] : [external]),
    ...(task.worldBlocks ?? []).filter(block => isNonCardOpen(block) && block.kind !== UNREAD_KIND),
  ];
};

/** Whether a task waits on the world: the old external wait, or any open non-card block. */
export const waitsOnWorld = (task: {
  readonly blocked?: { readonly reason: string; readonly since: string } | null | undefined;
  readonly worldBlocks?: readonly NonCardBlock[] | undefined;
}): boolean => (task.blocked !== null && task.blocked !== undefined) || openNonCardBlocks(task).length > 0;

/** The block kinds that wait for the owner himself: a task held only by these waits for him; it is not stuck. */
const OWNER_BLOCK_KINDS: ReadonlySet<string> = new Set(['decision', 'owner-action', 'approval']);

/** Whether a block waits for the owner himself. */
export const isOwnerBlock = (block: Pick<NonCardBlock, 'kind'>): boolean => OWNER_BLOCK_KINDS.has(block.kind);

/** Whether something that is no task holds `task` at `nowMs`: a snooze whose time has come holds nothing, though nobody has taken it away yet. */
export const heldByWorld = (task: Parameters<typeof waitsOnWorld>[0], nowMs: number): boolean =>
  (task.blocked !== null && task.blocked !== undefined) ||
  openNonCardBlocks(task).some(
    block => block.kind !== SNOOZED_KIND || block.nudgeAt === undefined || Date.parse(block.nudgeAt) > nowMs,
  );

/** Whether a task waits on the world for something that is NOT the owner (someone else, an event, access, any kind of its own): what "blocked" means. */
export const waitsOnWorldNotOwner = (task: Parameters<typeof waitsOnWorld>[0]): boolean =>
  openNonCardBlocks(task).some(block => !isOwnerBlock(block));

/** Whether a stored `until` is the older spelling (`shipped`, `released`) rather than a block kind. */
export const isStoredUntil = (until: string): boolean => Object.hasOwn(STORED_UNTIL, until);

/**
 * The kinds of wait the merge gate stands in for: a wait for a task to be built or released. Freeing one of these on a
 * clashing task is the one typed unblock that can waive the clash order (`undepend` does it for any wait); every other kind
 * (`legal-review`, `decision`, any custom one) says nothing about a file clash.
 */
export const SHIP_WAIT_KINDS: ReadonlySet<string> = new Set(['build-after', 'release-after']);

/** Whether a kind (or a stored `until`) is a ship wait: `build-after`, `release-after`, or the older `shipped` / `released`. */
export const isShipWait = (kind: string): boolean => SHIP_WAIT_KINDS.has(kindOfUntil(kind));
