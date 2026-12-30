/**
 * NOTHING OF THE BOARD RAISES AN ITEM BUT ITS DOOR (docs/board.md "The program raises nothing by itself"). `daemon/board-door.ts` is the one file that reaches Asks'
 * ways to raise something, and only its own limit for a day and the question for his yes go through them. Another file that names one of them is red here.
 */
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { BOARD_KINDS } from '../../daemon/board-door.ts';

const ROOT = new URL('../../daemon/', import.meta.url).pathname;
/** Asks' own ways: a member read off it, a `Pick` of it, or the name as a word of its own. */
const RAISES = [
  /\b(?:raiseAgenda|raiseRequest|oneOff)\b/u,
  /(?<!ports\.)\basks\??\.(?:raise|notify)\??\.?\(/u,
  /\bPick<\s*(?:AsksApiV2|BoardAsks)\s*,[^>]*'(?:raise|notify)'/u,
] as const;

const sources = (dir: string): readonly string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith('.ts') ? [path] : [];
  });

describe('the Board’s way into the agenda', () => {
  test('is one file', () => {
    const files = sources(ROOT);
    expect(files.length).toBeGreaterThan(100);
    const raising = files
      .filter(file => RAISES.some(pattern => pattern.test(readFileSync(file, 'utf8'))))
      .map(file => relative(ROOT, file));
    expect(raising).toEqual(['board-door.ts']);
  });

  test('raises money by itself and nothing else', () => {
    const goes = (way: string) => Object.entries(BOARD_KINDS).flatMap(([kind, is]) => (is === way ? [kind] : []));
    expect(goes('money')).toEqual(['day-limit']);
    expect(goes('yes').toSorted()).toEqual(['design', 'spec']);
  });
});
