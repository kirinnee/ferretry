import { describe, expect, it } from 'bun:test';
import {
  answerChoices,
  endedAgendas,
  isWaiting,
  mayHaveMoreOpen,
  OPEN_AGENDAS_LISTED,
  parseTopicTab,
  rankedWaiting,
  TOPIC_TABS,
  updatedAgo,
  waitingAgendas,
} from '../../../../app/lib/topic-model.ts';
import { NO_RANKING } from '../../../../app/lib/topic-read.ts';
import { summary } from '../../../support/app/topic-world.ts';

describe('the topic page tabs', () => {
  it('opens on Now unless the address names another of the five', () => {
    expect(TOPIC_TABS).toEqual(['now', 'tasks', 'decisions', 'watches', 'log']);
    expect(parseTopicTab(null)).toBe('now');
    expect(parseTopicTab('nonsense')).toBe('now');
    expect(parseTopicTab('watches')).toBe('watches');
  });
});

describe('which agendas wait on the owner', () => {
  it('lists the open ones, most urgent first, then the one that waited longest', () => {
    const list = [
      summary(1, { urgency: 1, at: '2026-12-18T09:00:00.000Z' }),
      summary(2, { urgency: 3, at: '2026-12-18T11:00:00.000Z' }),
      summary(3, { urgency: 1, at: '2026-12-18T08:00:00.000Z' }),
      summary(4, { urgency: 1, at: '2026-12-18T08:00:00.000Z' }),
      summary(5, { state: 'answered' }),
    ];
    expect(waitingAgendas(list).map(each => String(each.id))).toEqual(['A2', 'A3', 'A4', 'A1']);
    expect(isWaiting(summary(5, { state: 'dismissed' }))).toBe(false);
  });

  it('leaves a parked agenda out of both lists: a Later reply parks it until its time', () => {
    const parked = summary(6, { waiting: 'snoozed' });
    expect(isWaiting(parked)).toBe(false);
    expect(waitingAgendas([parked, summary(7)]).map(each => String(each.id))).toEqual(['A7']);
    expect(endedAgendas([parked])).toEqual([]);
  });

  it('lists the ended ones newest first', () => {
    const list = [
      summary(1, { state: 'answered', at: '2026-12-17T09:00:00.000Z' }),
      summary(2, { state: 'dismissed', at: '2026-12-18T09:00:00.000Z' }),
      summary(3, { state: 'archived', at: '2026-12-18T09:00:00.000Z' }),
      summary(4),
    ];
    expect(endedAgendas(list).map(each => String(each.id))).toEqual(['A3', 'A2', 'A1']);
  });

  it('breaks a tie by the NUMBER in the id, as Asks pages them (A23 before A4, never string order)', () => {
    const at = '2026-12-18T09:00:00.000Z';
    const list = [2, 23, 4, 19, 3].map(n => summary(n, { state: 'answered', at, closedAt: at }));
    expect(endedAgendas(list).map(each => String(each.id))).toEqual(['A23', 'A19', 'A4', 'A3', 'A2']);
  });
});

describe('the buttons an action offers', () => {
  it('a got-it offers its button and Later; a later only Later', () => {
    expect(answerChoices({ type: 'got-it' }).map(each => [each.key, each.recommended])).toEqual([
      ['got-it', true],
      ['__later', false],
    ]);
    expect(answerChoices({ type: 'later' }).map(each => [each.key, each.recommended])).toEqual([['__later', true]]);
  });

  it('a choice offers its options, marks the recommended one, and Later', () => {
    const choices = answerChoices({
      type: 'choice',
      options: [
        { id: 'a', label: 'A' },
        { id: 'b', label: 'B' },
      ],
      recommended: 'b',
      why: 'because',
    } as never);
    expect(choices.map(each => [each.key, each.recommended, each.reply.type])).toEqual([
      ['a', false, 'choice'],
      ['b', true, 'choice'],
      ['__later', false, 'later'],
    ]);
  });

  it('a form offers nothing here', () => {
    expect(answerChoices({ type: 'form', fields: [] } as never)).toEqual([]);
  });
});

describe('how long ago the topic moved', () => {
  const now = Date.parse('2026-12-18T12:00:00.000Z');
  it('says minutes, hours and days from the newest agenda', () => {
    expect(updatedAgo(['2026-12-18T11:30:00.000Z', '2026-12-01T00:00:00.000Z'], now)).toBe('Updated 30 min ago');
    expect(updatedAgo(['2026-12-18T11:59:59.000Z'], now)).toBe('Updated 1 min ago');
    expect(updatedAgo(['2026-12-18T09:00:00.000Z'], now)).toBe('Updated 3 h ago');
    expect(updatedAgo(['2026-12-15T12:00:00.000Z'], now)).toBe('Updated 3 d ago');
  });
  it('says nothing when no agenda says when', () => {
    expect(updatedAgo([], now)).toBe('');
    expect(updatedAgo(['not a time'], now)).toBe('');
  });
});

describe('a choice with an option called later', () => {
  it('keeps Later apart: two buttons, two keys, and Later is still the snooze', () => {
    const choices = answerChoices({
      type: 'choice',
      options: [{ id: 'later', label: 'Do it later' }],
      recommended: 'later',
      why: 'x',
    } as never);
    expect(new Set(choices.map(each => each.key)).size).toBe(2);
    expect(choices.map(each => each.reply)).toEqual([{ type: 'choice', choice: 'later' }, { type: 'later' }]);
  });
});

describe('the order the board ranks the decisions in', () => {
  const agendas = [summary(1, { urgency: 3 }), summary(2), summary(3), summary(4, { state: 'answered' })];

  it('puts the ranked ones first in the board’s order, then the rest by urgency and age', () => {
    const ranking = { order: ['A3', 'A2'], frees: new Map([['A3', 4]]) };
    expect(rankedWaiting(agendas, ranking).map(each => String(each.id))).toEqual(['A3', 'A2', 'A1']);
  });

  it('orders by urgency and age when the board ranks nothing', () => {
    expect(rankedWaiting(agendas, NO_RANKING).map(each => String(each.id))).toEqual(['A1', 'A2', 'A3']);
  });

  it('says there may be more when the read lists as many open agendas as it can', () => {
    const full = Array.from({ length: OPEN_AGENDAS_LISTED }, (_, n) => summary(n + 1));
    expect(mayHaveMoreOpen(full)).toBe(true);
    expect(mayHaveMoreOpen(full.slice(1))).toBe(false);
    expect(mayHaveMoreOpen([...full.slice(1), summary(99, { state: 'answered' })])).toBe(false);
  });
});
