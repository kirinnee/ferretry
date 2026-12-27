/**
 * THE TOPIC PAGE'S PURE PARTS (Work E16): the five built-in tabs and which of them hold something, how long since the topic moved, and where the rest of its open items go
 * on from. Plain values in, plain values out: no read, no clock, no DOM.
 */

import type { AgendaSummaryRead, MoreOpen, TopicHolds, TopicReadView } from '../../contract/index.ts';

export const TOPIC_TABS = ['now', 'tasks', 'decisions', 'watches', 'log'] as const;
export type TopicTabId = (typeof TOPIC_TABS)[number];

/** The tab a `?tab=` names; anything else is Now. */
export const parseTopicTab = (value: string | null): TopicTabId => TOPIC_TABS.find(tab => tab === value) ?? 'now';

/**
 * The built-in tabs a topic has: those among `tabs` that hold something, and the one that is open (a link may name an empty one, and nobody is
 * moved off a tab because it ran empty). What the board has not said yet (`holds`) is not there yet, so a tab comes and never blinks away.
 */
export const heldTabs = ({
  tabs,
  open,
  read,
  agendas,
  more,
  holds,
}: {
  readonly tabs: readonly TopicTabId[];
  readonly open: TopicTabId | null;
  readonly read: Pick<TopicReadView, 'agendas' | 'moreClosed'>;
  readonly agendas: readonly AgendaSummaryRead[];
  readonly more: MoreOpen;
  readonly holds: TopicHolds | undefined;
}): readonly TopicTabId[] => {
  const holding: Readonly<Record<TopicTabId, boolean>> = {
    now: true,
    tasks: holds?.tasks === true,
    decisions: more !== 'none' || agendas.some(agenda => agenda.state === 'open'),
    watches: holds?.watches === true,
    log: holds?.tasks === true || read.moreClosed !== undefined || read.agendas.some(agenda => agenda.state !== 'open'),
  };
  return tabs.filter(tab => holding[tab] || tab === open);
};

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const ago = (age: number): string => {
  if (age < HOUR) return `${Math.max(1, Math.floor(age / 60_000))} min ago`;
  return age < DAY ? `${Math.floor(age / HOUR)} h ago` : `${Math.floor(age / DAY)} d ago`;
};

/** "Updated 3 h ago": the newest time among `times`, in the words a header uses; empty when none parses. */
export const updatedAgo = (times: readonly string[], now: number): string => {
  const newest = Math.max(...times.map(time => Date.parse(time)).filter(time => !Number.isNaN(time)));
  return Number.isFinite(newest) ? `Updated ${ago(Math.max(0, now - newest))}` : '';
};

/** "Started 3 h ago": a row of the list knows only when its topic was started, a rewrite does not move that time. Empty when it does not parse. */
export const startedAgo = (at: string, now: number): string => {
  const started = Date.parse(at);
  return Number.isNaN(started) ? '' : `started ${ago(Math.max(0, now - started))}`;
};

/** The most OPEN agendas one topic read lists (Asks cuts there and does not say so): a list this long may be cut. */
export const OPEN_AGENDAS_LISTED = 50;

/** Whether the topic holds as many open agendas as a read lists, so there may be more than the page can show. */
export const mayHaveMoreOpen = (agendas: readonly AgendaSummaryRead[]): boolean =>
  agendas.filter(agenda => agenda.state === 'open').length >= OPEN_AGENDAS_LISTED;

const numberOf = (id: string): number => Number(id.slice(1));

/**
 * Where the next page of OPEN agendas goes on from: the lowest numbered open agenda read so far (a page runs newest first). The topic's own
 * old ask carries the topic's id and is no row of a page, so it never sets the cursor. `undefined` when no agenda is open.
 */
export const openCursor = (agendas: readonly AgendaSummaryRead[], topic: string): string | undefined =>
  agendas
    .filter(agenda => agenda.state === 'open' && agenda.id !== topic)
    .reduce<AgendaSummaryRead | undefined>(
      (lowest, agenda) => (lowest === undefined || numberOf(agenda.id) < numberOf(lowest.id) ? agenda : lowest),
      undefined,
    )?.id;

/** "Changed 12 min ago": when a topic last changed. Empty when it does not parse. */
export const changedAgo = (at: string, now: number): string => {
  const changed = Date.parse(at);
  return Number.isNaN(changed) ? '' : `Changed ${ago(Math.max(0, now - changed))}`;
};
