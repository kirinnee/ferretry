/**
 * THE TOPIC PAGE'S PURE PARTS (Work E16): the five tabs, which agendas wait on the owner and in what order, and the buttons an
 * agenda's action offers. Plain values in, plain values out: no read, no clock, no DOM.
 */

import type { AgendaAction, AgendaReplyInput } from '@ferretry/core-asks/contract/v2';
import type { AgendaSummaryRead } from './topic-read.ts';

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

/** The agendas that ended (answered, dismissed, archived), newest first. A parked one has not ended: it comes back to Decisions when its time does. */
export const endedAgendas = (agendas: readonly AgendaSummaryRead[]): readonly AgendaSummaryRead[] =>
  agendas
    .filter(agenda => agenda.state !== 'open')
    .sort((left, right) => byTime(right, left) || right.id.localeCompare(left.id));

/** One button on an agenda: its words, whether it is the writer's recommendation, and the reply it sends. */
export interface AnswerChoice {
  readonly key: string;
  readonly label: string;
  readonly recommended: boolean;
  readonly reply: AgendaReplyInput['reply'];
}

const LATER: AnswerChoice = { key: 'later', label: 'Later', recommended: false, reply: { type: 'later' } };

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
