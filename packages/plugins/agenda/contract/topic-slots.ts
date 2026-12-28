/**
 * WHERE AGENDA AND A TOPIC'S PAGE MEET. The page of a topic is Topics' and offers slots; Agenda fills two of them (the items that wait, the
 * Log) and draws a third inside its Log. An item may show one page of a topic: there Agenda offers the slot and Topics fills it. Neither
 * plugin names the other: each writes the slot's name and props out, and `scripts/gen/tests/plugins-that-pair.test.ts` holds both sides the
 * same. On a machine without Topics no slot of its page is there to fill, and an item says in one line that its topic's page is hidden.
 */
import type { AgendaSummaryRead, MoreOpen, PageTab } from '@ferretry/core-asks/contract/v2';

/** The Decisions tab of a topic's page: the items of the topic that wait on the owner, answered in place. */
export const TOPIC_DECISIONS_SLOT = 'topics.decisions' as const;
/** The Log tab of a topic's page: how the topic's items ended and what its tasks did. */
export const TOPIC_LOG_SLOT = 'topics.log' as const;
/** Under the Log: the recent checks of the watches on the topic's tasks (Loops). */
export const TOPIC_CHECKS_SLOT = 'agenda.topic-checks' as const;
/** One page of a topic inside an item (its `from-topic` tab). */
export const ITEM_TOPIC_PAGE_SLOT = 'agenda.item-topic-page' as const;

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

/** What an item's `from-topic` tab hands the panel in {@link ITEM_TOPIC_PAGE_SLOT}. */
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

const fields = (props: unknown): Record<string, unknown> | undefined =>
  typeof props === 'object' && props !== null ? (props as Record<string, unknown>) : undefined;

/** A narrowing for the Decisions panel: the props are untyped at the shell, so the panel checks what it reads. */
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

/** A narrowing for the Log panel: the props are untyped at the shell, so the panel checks what it reads. */
export function isTopicLogSlotProps(props: unknown): props is TopicLogSlotProps {
  const read = fields(props);
  return typeof read?.topic === 'string' && Array.isArray(read.agendas);
}
