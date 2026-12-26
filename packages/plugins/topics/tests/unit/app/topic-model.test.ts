import { describe, expect, it } from 'bun:test';
import {
  heldTabs,
  mayHaveMoreOpen,
  OPEN_AGENDAS_LISTED,
  parseTopicTab,
  startedAgo,
  TOPIC_TABS,
  updatedAgo,
} from '../../../app/lib/topic-model.ts';
import { summary } from '../../support/app/topic-world.ts';

describe('the topic page tabs', () => {
  it('opens on Now unless the address names another of the five', () => {
    expect(TOPIC_TABS).toEqual(['now', 'tasks', 'decisions', 'watches', 'log']);
    expect(parseTopicTab(null)).toBe('now');
    expect(parseTopicTab('nonsense')).toBe('now');
    expect(parseTopicTab('watches')).toBe('watches');
  });
});

describe('which tabs hold something', () => {
  const empty: Parameters<typeof heldTabs>[0] = {
    tabs: TOPIC_TABS,
    open: null,
    read: { agendas: [] },
    agendas: [],
    more: 'none',
    holds: undefined,
  };
  it('has only Now while nothing is on the topic, and the empty one that is open', () => {
    expect(heldTabs(empty)).toEqual(['now']);
    expect(heldTabs({ ...empty, holds: { tasks: false, watches: false } })).toEqual(['now']);
    expect(heldTabs({ ...empty, open: 'watches' })).toEqual(['now', 'watches']);
  });
  it('has Decisions while an item is open or may be, and the Log once something ended', () => {
    expect(heldTabs({ ...empty, agendas: [summary(2)] })).toEqual(['now', 'decisions']);
    expect(heldTabs({ ...empty, agendas: [summary(2, { state: 'answered' })] })).toEqual(['now']);
    expect(heldTabs({ ...empty, more: 'cut' })).toEqual(['now', 'decisions']);
    expect(heldTabs({ ...empty, read: { agendas: [summary(2, { state: 'answered' })] } })).toEqual(['now', 'log']);
    expect(heldTabs({ ...empty, read: { agendas: [], moreClosed: 'A3' as never } })).toEqual(['now', 'log']);
  });
  it('has what the board says it holds (a task has a history), and never a tab the machine has not', () => {
    expect(heldTabs({ ...empty, holds: { tasks: true, watches: false } })).toEqual(['now', 'tasks', 'log']);
    expect(heldTabs({ ...empty, holds: { tasks: true, watches: true }, tabs: ['now', 'log'] })).toEqual(['now', 'log']);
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
  it('says of a row in the list when its topic was started, the only time the list knows', () => {
    expect(startedAgo('2026-12-18T11:30:00.000Z', now)).toBe('Started 30 min ago');
    expect(startedAgo('2026-12-13T12:00:00.000Z', now)).toBe('Started 5 d ago');
    expect(startedAgo('not a time', now)).toBe('');
  });
});

describe('how far a read of open agendas reaches', () => {
  it('says there may be more when the read lists as many open agendas as it can', () => {
    const full = Array.from({ length: OPEN_AGENDAS_LISTED }, (_, n) => summary(n + 1));
    expect(mayHaveMoreOpen(full)).toBe(true);
    expect(mayHaveMoreOpen(full.slice(1))).toBe(false);
    expect(mayHaveMoreOpen([...full.slice(1), summary(99, { state: 'answered' })])).toBe(false);
  });
});
