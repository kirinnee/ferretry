/**
 * THE SLOTS OF THE TOPIC PAGE (`/topic/:topic`). A topic HOLDS items, tasks and watches, and each of them is another plugin's: the page
 * offers a slot for each and mounts whatever panel an installed plugin contributes, knowing nothing of what is drawn there. The slot's
 * `subject` is the topic's ask id. Agenda, Board and Loops write the names out, and nothing here names any of them in an import: that both
 * sides say the same is held over the whole house (`scripts/gen/tests/plugins-that-pair.test.ts`).
 *
 * The four older names keep the `agenda.` they were given while this page was the Agenda's: a panel is found by its name, and the plugins
 * that fill them need no change for the page to move.
 */
import type { AgendaSummaryRead, MoreOpen, PageTab } from './topic-read.ts';

/** The Tasks tab: the topic's tasks in the nine Work lanes (Board). */
export const TOPIC_TASKS_SLOT = 'agenda.topic-tasks' as const;
/** The Watches tab: the watches running on the topic's tasks, each with its quiet count and last check (Loops). */
export const TOPIC_WATCHES_SLOT = 'agenda.topic-watches' as const;
/** The header's health line: On track, At risk or Off track, from the topic's tasks (Board). */
export const TOPIC_HEALTH_SLOT = 'agenda.topic-health' as const;
/** The Log tab's checks: the recent checks of the watches on the topic's tasks, newest first (Loops). */
export const TOPIC_CHECKS_SLOT = 'agenda.topic-checks' as const;
/** The Decisions tab: the items of the topic that wait on the owner, answered in place (Agenda). With no panel here there is no such tab. */
export const TOPIC_DECISIONS_SLOT = 'topics.decisions' as const;
/** The Log tab: how the topic's items ended and what its tasks did (Agenda), with {@link TOPIC_CHECKS_SLOT} under it. */
export const TOPIC_LOG_SLOT = 'topics.log' as const;

/**
 * A small section of notes under the facts at the head of the page (the goal, when it was last changed, the health line): any plugin may say
 * a short thing about the whole topic there. The `subject` is the topic's ask id and the props are `{ stamp }`, which changes whenever the topic read moved.
 */
export const TOPIC_NOTES_SLOT = 'topics.notes' as const;

/** Every slot the topic page offers, in one list a test can pair against the panels other plugins contribute. */
export const TOPIC_PAGE_SLOTS = [
  TOPIC_TASKS_SLOT,
  TOPIC_WATCHES_SLOT,
  TOPIC_HEALTH_SLOT,
  TOPIC_CHECKS_SLOT,
  TOPIC_DECISIONS_SLOT,
  TOPIC_LOG_SLOT,
  TOPIC_NOTES_SLOT,
] as const;

/** What is on a topic that only its board knows; the page has a tab for a thing only where there is some of it. */
export interface TopicHolds {
  readonly tasks: boolean;
  readonly watches: boolean;
}

/** What the page hands the health line, the one read of the topic's tasks that is always on the page. */
export interface TopicHealthSlotProps {
  /** The topic's ask id (`A12`): the same text as the slot's `subject`. */
  readonly topic: string;
  readonly onHolds: (holds: TopicHolds) => void;
}

/** What the page hands the Decisions panel: the items it has read already, so no panel reads the topic a second time. */
export interface TopicDecisionsSlotProps {
  /** The topic's ask id (`A12`): the same text as the slot's `subject`. */
  readonly topic: string;
  /** The topic's lead ferret, whose page an old ask opens on. */
  readonly lead?: string | undefined;
  /** Every open item of the topic that could be read, and the closed ones its read listed. */
  readonly agendas: readonly AgendaSummaryRead[];
  /** Whether open items may still be missing from `agendas`. */
  readonly more: MoreOpen;
  /** Changes whenever the topic read moved: what each decision draws is read again on it. */
  readonly stamp: string;
  /** An answer went in: the topic is read again. */
  readonly onAnswered: () => void;
}

/** What the page hands the Log panel. */
export interface TopicLogSlotProps {
  /** The topic's ask id (`A12`): the same text as the slot's `subject`. */
  readonly topic: string;
  /** The items of the topic's own read (the first page of the ended ones among them). */
  readonly agendas: readonly AgendaSummaryRead[];
  /** Where the ended items go on from; none when the read listed them all. */
  readonly moreClosed?: string | undefined;
}

const fields = (props: unknown): Record<string, unknown> | undefined =>
  typeof props === 'object' && props !== null ? (props as Record<string, unknown>) : undefined;

/** A narrowing for a contributing panel: the props are untyped at the shell, so the panel checks what it reads. */
export function isTopicDecisionsSlotProps(props: unknown): props is TopicDecisionsSlotProps {
  const read = fields(props);
  return (
    typeof read?.topic === 'string' &&
    Array.isArray(read.agendas) &&
    typeof read.more === 'string' &&
    typeof read.stamp === 'string' &&
    typeof read.onAnswered === 'function'
  );
}

/** A narrowing for a contributing panel: the props are untyped at the shell, so the panel checks what it reads. */
export function isTopicLogSlotProps(props: unknown): props is TopicLogSlotProps {
  const read = fields(props);
  return typeof read?.topic === 'string' && Array.isArray(read.agendas);
}

// ─── a page of a topic, drawn by somebody else ──────────────────────────────────────────────────────────────────

/**
 * One page of a topic inside an item (its `from-topic` tab): the Agenda's item page offers the slot and hands the page it read, and this
 * plugin draws it exactly as the topic's own page does. The name is the Agenda's (it offers it) and is written out here too.
 */
export const ITEM_TOPIC_PAGE_SLOT = 'agenda.item-topic-page' as const;

export interface ItemTopicPageSlotProps {
  /** The page to draw. */
  readonly tab: PageTab;
  /** Every page of the topic: a `:::view` line may name a view of another page. */
  readonly tabs: readonly PageTab[];
  /** What the words are remembered by (folds, the place in them). */
  readonly docKey: string;
  /** The ferret that leads the topic: beside its chat the whole topic opens. The topic itself is the slot's `subject`. */
  readonly lead?: string | undefined;
}

/** A narrowing for the panel in {@link ITEM_TOPIC_PAGE_SLOT}. */
export function isItemTopicPageSlotProps(props: unknown): props is ItemTopicPageSlotProps {
  const read = fields(props);
  return fields(read?.tab) !== undefined && Array.isArray(read?.tabs) && typeof read?.docKey === 'string';
}
