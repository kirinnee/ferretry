/**
 * THE TOPIC PAGE'S PURE PARTS (Work E16): the five tabs, which agendas wait on the owner and in what order, and the buttons an
 * agenda's action offers. Plain values in, plain values out: no read, no clock, no DOM.
 */

import {
  type AgendaAction,
  type AgendaReplyInput,
  type ClosedCursor,
  closedCursorBefore,
  closedCursorOf,
} from '@ferretry/core-asks/contract/v2';
import type { AgendaSummaryRead, DecisionRanking } from './topic-read.ts';

export const TOPIC_TABS = ['now', 'tasks', 'decisions', 'watches', 'log'] as const;
export type TopicTabId = (typeof TOPIC_TABS)[number];

export const TOPIC_TAB_LABEL: Readonly<Record<TopicTabId, string>> = {
  now: 'Now',
  tasks: 'Tasks',
  decisions: 'Decisions',
  watches: 'Watches',
  log: 'Log',
};

/** The tab a `?tab=` names; anything else is Now. */
export const parseTopicTab = (value: string | null): TopicTabId => TOPIC_TABS.find(tab => tab === value) ?? 'now';

/** An agenda waits on the owner while it is open and not parked (a Later reply snoozes it until its time). */
export const isWaiting = (agenda: AgendaSummaryRead): boolean =>
  agenda.state === 'open' && agenda.waiting !== 'snoozed';

const byTime = (left: AgendaSummaryRead, right: AgendaSummaryRead): number =>
  Date.parse(left.at) - Date.parse(right.at);

/** The agendas that wait on the owner: most urgent first, then the one that has waited longest. */
export const waitingAgendas = (agendas: readonly AgendaSummaryRead[]): readonly AgendaSummaryRead[] =>
  agendas
    .filter(isWaiting)
    .sort((left, right) => right.urgency - left.urgency || byTime(left, right) || left.id.localeCompare(right.id));

/** When an ended agenda ended: its closing time (an event of the topic's Log), else the time it was raised. */
export const endedAt = (agenda: AgendaSummaryRead): string => agenda.closedAt ?? agenda.at;

/** The place of an ended agenda in the closed list the Log shows (when it ended, then its id): what Asks pages the list by. */
export const closedPlace = (agenda: AgendaSummaryRead): ClosedCursor => closedCursorOf(endedAt(agenda), agenda.id);

/** How an agenda that closed without an answer reads in the Log: the word its writer closed it with, so an approved spec says "approved", never "dismissed". */
const CLOSED_WORDS: Readonly<Record<string, string>> = {
  approved: 'approved',
  refused: 'refused',
  'changes-asked': 'changes asked',
  'not-now': 'not now',
  withdrawn: 'withdrawn',
  superseded: 'replaced',
  'source-gone': 'no longer needed',
  expired: 'expired',
  dismissed: 'dismissed',
};

/** How an ended agenda ended, in words: an answered one says so; one closed without an answer names the reason it was closed with. */
export const endedWords = (agenda: AgendaSummaryRead): string =>
  agenda.closeReason === undefined ? agenda.state : (CLOSED_WORDS[agenda.closeReason] ?? agenda.state);

/** The agendas that ended (answered, dismissed, archived), newest end first, ties by id number (the order Asks pages them in). A parked one has not ended: it comes back to Decisions when its time does. */
export const endedAgendas = (agendas: readonly AgendaSummaryRead[]): readonly AgendaSummaryRead[] =>
  agendas
    .filter(agenda => agenda.state !== 'open')
    .sort((left, right) => {
      // Asks' own order, from the same rule as its cursor: the later end first, a tie by the NUMBER in the id (A23 before A4, never string order).
      const [a, b] = [closedPlace(left), closedPlace(right)];
      return closedCursorBefore(a, b) ? 1 : closedCursorBefore(b, a) ? -1 : 0;
    });

/** One button on an agenda: its words, whether it is the writer's recommendation, and the reply it sends. */
export interface AnswerChoice {
  readonly key: string;
  readonly label: string;
  readonly recommended: boolean;
  readonly reply: AgendaReplyInput['reply'];
}

/** Keyed apart from every option id (an option may well be called `later`): one React key, and `press` finds the button it means. */
const LATER: AnswerChoice = { key: '__later', label: 'Later', recommended: false, reply: { type: 'later' } };

/**
 * What the owner may press for an action. A choice offers its options and Later; a got-it its one button and Later; a later
 * only Later. A form is answered where its fields are (the CLI's `--values`), so it offers nothing here.
 */
export const answerChoices = (action: AgendaAction): readonly AnswerChoice[] => {
  switch (action.type) {
    case 'got-it':
      return [{ key: 'got-it', label: 'Got it', recommended: true, reply: { type: 'got-it' } }, LATER];
    case 'later':
      return [{ ...LATER, recommended: true }];
    case 'choice':
      return [
        ...action.options.map(option => ({
          key: option.id,
          label: option.label,
          recommended: option.id === action.recommended,
          reply: { type: 'choice' as const, choice: option.id },
        })),
        LATER,
      ];
    case 'form':
      return [];
  }
};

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

/**
 * The waiting agendas in the order the owner should take them: the board's ranking first (what each frees, most first), then the ones
 * the board does not rank, most urgent and longest waiting first.
 */
export const rankedWaiting = (
  agendas: readonly AgendaSummaryRead[],
  ranking: DecisionRanking,
): readonly AgendaSummaryRead[] => {
  const place = (agenda: AgendaSummaryRead): number => {
    const at = ranking.order.indexOf(agenda.id);
    return at === -1 ? Number.POSITIVE_INFINITY : at;
  };
  return [...waitingAgendas(agendas)].sort((left, right) => {
    const l = place(left);
    const r = place(right);
    return l === r ? 0 : l < r ? -1 : 1;
  });
};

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

/**
 * An OLD ask read as the topic's own agenda (the topic is the ask itself, so its id is the topic's). It is answered where it always was:
 * `POST /v1/agendas/:id/answer` is for agendas of the new kind and answers 404 for it.
 */
export const isOldAsk = (agenda: AgendaSummaryRead, topic: string): boolean => agenda.id === topic;
