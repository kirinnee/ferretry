/**
 * THE TOPIC PAGE'S PURE PARTS (Work E16): the five built-in tabs, how long since the topic moved, and where the rest of its open items go
 * on from. Plain values in, plain values out: no read, no clock, no DOM.
 */

import type { AgendaSummaryRead } from '../../contract/index.ts';

export const TOPIC_TABS = ['now', 'tasks', 'decisions', 'watches', 'log'] as const;
export type TopicTabId = (typeof TOPIC_TABS)[number];

/** The tab a `?tab=` names; anything else is Now. */
export const parseTopicTab = (value: string | null): TopicTabId => TOPIC_TABS.find(tab => tab === value) ?? 'now';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** "Updated 3 h ago": the newest time among `times`, in the words a header uses; empty when none parses. */
export const updatedAgo = (times: readonly string[], now: number): string => {
  const newest = Math.max(...times.map(time => Date.parse(time)).filter(time => !Number.isNaN(time)));
  if (!Number.isFinite(newest)) return '';
  const age = Math.max(0, now - newest);
  if (age < HOUR) return `Updated ${Math.max(1, Math.floor(age / 60_000))} min ago`;
  if (age < DAY) return `Updated ${Math.floor(age / HOUR)} h ago`;
  return `Updated ${Math.floor(age / DAY)} d ago`;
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
