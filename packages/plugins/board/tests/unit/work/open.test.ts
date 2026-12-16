import { describe, expect, test } from 'bun:test';
import {
  type TargetEvents,
  type TargetFacts,
  blockStatus,
  freedEventOf,
  isOpen,
} from '../../../daemon/lib/work/open.ts';

const NONE: TargetEvents = {
  approved: false,
  built: false,
  proven: false,
  done: false,
  released: false,
  merged: false,
};
const target = (happened: Partial<TargetEvents> = {}, ended = false, settled = false): TargetFacts => ({
  ended,
  settled,
  happened: { ...NONE, ...happened },
});
const card = (freedBy: string, freedAt?: string) => ({ on: 'F2', freedBy, freedAt });

describe('blockStatus', () => {
  test.each(['approved', 'built', 'proven', 'done', 'released', 'merged'] as const)(
    'a block freed by %s is open until it happens and freed after',
    event => {
      expect(blockStatus(card(event), target())).toBe('open');
      expect(blockStatus(card(event), target({ [event]: true }))).toBe('freed');
    },
  );

  test('only the named event frees it', () => {
    expect(blockStatus(card('built'), target({ approved: true, done: true }))).toBe('open');
  });

  test('a person freeing it wins, whatever the target did', () => {
    expect(blockStatus(card('built', '2026-12-16T00:00:00Z'), target())).toBe('freed');
    expect(blockStatus(card('built', '2026-12-16T00:00:00Z'), undefined)).toBe('freed');
  });

  test('an event the board cannot see leaves a card block open until a person frees it', () => {
    expect(blockStatus(card('legal-signed'), target({ done: true, merged: true }))).toBe('open');
  });

  test('a block on the world is open until freedAt, and its target is never read', () => {
    expect(blockStatus({ on: null, freedBy: 'owner-decision' }, undefined)).toBe('open');
    expect(blockStatus({ on: null, freedBy: 'owner-decision', freedAt: '2026-12-16T00:00:00Z' }, undefined)).toBe(
      'freed',
    );
  });

  test('a missing or ended target is dangling, even if its event had happened', () => {
    expect(blockStatus(card('built'), undefined)).toBe('dangling');
    expect(blockStatus(card('built'), target({}, true))).toBe('dangling');
    expect(blockStatus(card('built'), target({ built: true }, true))).toBe('dangling');
  });

  test('isOpen holds a dangling block back: it is never silently open', () => {
    expect(isOpen(card('built'), undefined)).toBe(true);
    expect(isOpen(card('built'), target())).toBe(true);
    expect(isOpen(card('built'), target({ built: true }))).toBe(false);
  });
});

describe('freedEventOf', () => {
  test('the stored words read as their kinds', () => {
    expect(freedEventOf('shipped', undefined)).toBe('built');
    expect(freedEventOf('released', undefined)).toBe('released');
  });

  test('each built-in kind has its event', () => {
    expect(freedEventOf('spec-after', undefined)).toBe('approved');
    expect(freedEventOf('build-after', undefined)).toBe('built');
    expect(freedEventOf('proven-after', undefined)).toBe('proven');
    expect(freedEventOf('done-after', undefined)).toBe('done');
    expect(freedEventOf('release-after', undefined)).toBe('released');
    expect(freedEventOf('conflict', undefined)).toBe('merged');
  });

  test('a named event beats the kind, and a kind with no default is freed by hand', () => {
    expect(freedEventOf('build-after', 'merged')).toBe('merged');
    expect(freedEventOf('legal-review', undefined)).toBe('by-hand');
  });
});

describe('a block on a settled task whose event never came is dangling (3487 round 2, 6)', () => {
  test.each(['approved', 'built', 'proven'] as const)('%s that has not happened by done will not: dangling', event => {
    expect(blockStatus(card(event), target({ done: true }, false, true))).toBe('dangling');
    expect(isOpen(card(event), target({ done: true }, false, true))).toBe(true);
  });

  test.each(['released', 'merged'] as const)('%s can still arrive after done: open', event => {
    expect(blockStatus(card(event), target({ done: true }, false, true))).toBe('open');
  });

  test('an event that happened frees it, settled or not, and an event the board cannot see stays open', () => {
    expect(blockStatus(card('built'), target({ built: true }, false, true))).toBe('freed');
    expect(blockStatus(card('legal-signed'), target({ done: true }, false, true))).toBe('open');
  });
});
