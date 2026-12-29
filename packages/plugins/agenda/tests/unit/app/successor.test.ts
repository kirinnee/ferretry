import { describe, expect, it } from 'bun:test';
import { successorOf } from '../../../app/lib/successor.ts';
import type { AskRow } from '../../../contract/index.ts';
import { row } from '../../support/app/ask-world.ts';

const watch = (n: number, over: Partial<AskRow> = {}) =>
  row(n, { raiser: 'loops', about: { kind: 'task', ref: 'F12' }, from: undefined, ...over });

describe('the new item an item gave way to', () => {
  const old = { ...watch(1, { state: 'dismissed' }), closeReason: 'superseded' } as const;

  it('is the newest open item of the same raiser about the same thing', () => {
    const rows = [watch(2), watch(3), watch(4, { raiser: 'board' }), watch(5, { about: { kind: 'task', ref: 'F99' } })];
    expect(successorOf(rows, old)?.id as string | undefined).toBe('A3');
  });

  it('is nothing when no such item is open, or for an item that closed another way, or one still open', () => {
    expect(successorOf([watch(2, { state: 'dismissed' })], old)).toBeUndefined();
    expect(successorOf([watch(2)], { ...old, closeReason: 'withdrawn' })).toBeUndefined();
    expect(successorOf([watch(2)], watch(1))).toBeUndefined();
    expect(successorOf([watch(2)], undefined)).toBeUndefined();
    expect(successorOf([watch(2)], { ...old, raiser: undefined })).toBeUndefined();
  });

  it('is only an item raised after the closed one: an older open question of the same raiser is not what replaced it', () => {
    const later = watch(3, { at: '2026-12-09T11:30:00.000Z' });
    const older = watch(2, { at: '2026-12-09T08:00:00.000Z' });
    const closedAt = { ...old, at: '2026-12-09T10:01:00.000Z' } as const;
    expect(successorOf([older], closedAt)).toBeUndefined();
    expect(successorOf([older, later], closedAt)?.id as string | undefined).toBe('A3');
  });

  it('is found for an item of the program that an older build wrote about no ferret', () => {
    const plan = (n: number, over: Partial<AskRow> = {}) =>
      row(n, {
        raiser: 'board',
        type: 'agenda',
        raisedBy: 'daemon',
        from: undefined,
        about: { kind: 'machine' },
        ...over,
      });
    const before = { ...plan(1, { state: 'dismissed' }), closeReason: 'superseded' } as const;
    expect(successorOf([plan(2, { about: { kind: 'ferret', ref: 'f1' } })], before)?.id as string | undefined).toBe(
      'A2',
    );
    expect(successorOf([plan(2, { about: { kind: 'ferret', ref: 'f1' }, raisedBy: 'agent' })], before)).toBeUndefined();
  });

  it('never is the closed item itself', () => {
    expect(successorOf([watch(1)], old)).toBeUndefined();
  });
});
