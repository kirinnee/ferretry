import { describe, expect, it } from 'bun:test';
import {
  answerChoices,
  endedAgendas,
  isWaiting,
  parseTopicTab,
  TOPIC_TABS,
  updatedAgo,
  waitingAgendas,
} from '../../../../app/lib/topic-model.ts';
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
});

describe('the buttons an action offers', () => {
  it('a got-it offers its button and Later; a later only Later', () => {
    expect(answerChoices({ type: 'got-it' }).map(each => [each.key, each.recommended])).toEqual([
      ['got-it', true],
      ['later', false],
    ]);
    expect(answerChoices({ type: 'later' }).map(each => [each.key, each.recommended])).toEqual([['later', true]]);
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
      ['later', false, 'later'],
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
