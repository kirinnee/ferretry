import { describe, expect, test } from 'bun:test';
import {
  BoardDependencySchema,
  CardActionRequestSchema,
  NonCardBlockSchema,
  isCardBlockEvent,
  isShipWait,
  isStoredUntil,
  kindOfUntil,
  openNonCardBlocks,
  waitsOnWorld,
} from '../../../contract/index.ts';

const AT = '2026-12-16T10:00:00.000Z';
const world = { kind: 'decision', on: null, freedBy: 'owner-decision', since: AT, note: 'pick one' } as const;

describe('block kinds on the wire', () => {
  test('a dependency stored before kinds existed still parses and reads as its kind', () => {
    expect(BoardDependencySchema.parse({ task: { id: 'F2' }, until: 'shipped' }).until).toBe('shipped');
    expect(kindOfUntil('shipped')).toBe('build-after');
    expect(kindOfUntil('released')).toBe('release-after');
    expect(kindOfUntil('legal-review')).toBe('legal-review');
    expect(isStoredUntil('shipped')).toBe(true);
    expect(isStoredUntil('build-after')).toBe(false);
    expect(isStoredUntil('toString')).toBe(false);
  });

  test('a dependency carries the event, when, the note and a nudge', () => {
    const parsed = BoardDependencySchema.parse({
      task: { id: 'F2' },
      until: 'done-after',
      freedBy: 'built',
      since: AT,
      note: 'needs it',
      nudgeAt: AT,
      freedAt: AT,
    });
    expect(parsed).toMatchObject({ freedBy: 'built', since: AT, freedAt: AT });
  });

  test.each(['Build After', 'build_after', '', '-x', 'a'.repeat(49)])('%j is not a kind', until => {
    expect(BoardDependencySchema.safeParse({ task: { id: 'F2' }, until }).success).toBe(false);
  });

  test('a world block is strict: it names no task, and its note says what it waits for', () => {
    expect(NonCardBlockSchema.safeParse(world).success).toBe(true);
    expect(NonCardBlockSchema.safeParse({ ...world, on: 'F2' }).success).toBe(false);
    expect(NonCardBlockSchema.safeParse({ ...world, note: ' ' }).success).toBe(false);
    expect(NonCardBlockSchema.safeParse({ ...world, extra: 1 }).success).toBe(false);
  });

  test('open blocks are the ones nobody freed; a task waits on the world while one is open', () => {
    const freed = { ...world, kind: 'access', freedAt: AT };
    expect(openNonCardBlocks({ worldBlocks: [world, freed] })).toEqual([world]);
    expect(waitsOnWorld({ blocked: null, worldBlocks: [freed] })).toBe(false);
    expect(waitsOnWorld({ blocked: null, worldBlocks: [world] })).toBe(true);
    expect(waitsOnWorld({ blocked: { reason: 'waiting', since: AT } })).toBe(true);
    expect(waitsOnWorld({ blocked: null })).toBe(false);
  });

  test('the events the board can see are a closed list', () => {
    expect(isCardBlockEvent('built')).toBe(true);
    expect(isCardBlockEvent('owner-decision')).toBe(false);
  });

  test('block and unblock take a kind; the options that need one refuse without it', () => {
    const parse = (value: unknown) => CardActionRequestSchema.safeParse(value).success;
    expect(parse({ action: 'block', reason: 'x' })).toBe(true);
    expect(parse({ action: 'block', reason: 'x', kind: 'decision' })).toBe(true);
    expect(parse({ action: 'block', reason: 'x', on: { id: 'F2' } })).toBe(false);
    expect(parse({ action: 'block', reason: 'x', freedBy: 'built' })).toBe(false);
    expect(parse({ action: 'unblock', kind: 'decision', on: { id: 'F2' } })).toBe(true);
    expect(parse({ action: 'depend', task: { id: 'F2' }, until: 'done-after', freedBy: 'done', note: 'n' })).toBe(true);
  });
});

describe('isShipWait (3487 round 4)', () => {
  test.each(['build-after', 'release-after', 'shipped', 'released'])('%s is a ship wait', kind => {
    expect(isShipWait(kind)).toBe(true);
  });

  test.each(['legal-review', 'decision', 'spec-after', 'done-after', 'proven-after', 'conflict', 'constructor'])(
    '%s is not',
    kind => {
      expect(isShipWait(kind)).toBe(false);
    },
  );
});
