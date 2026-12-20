import { expect, test } from 'bun:test';
import { transcriptRootsOf } from '../../../tail/lib/roots.ts';

test('the homes the daemon names are the absolute folders of a JSON list; anything else names none', () => {
  expect(transcriptRootsOf('["/h/.claude","/h/.codex"]')).toEqual(['/h/.claude', '/h/.codex']);
  expect(transcriptRootsOf('["/h/.claude","relative/home"]')).toEqual(['/h/.claude']);
  expect(transcriptRootsOf(undefined)).toEqual([]);
  expect(transcriptRootsOf('not json')).toEqual([]);
  expect(transcriptRootsOf('{"a":1}')).toEqual([]);
  expect(transcriptRootsOf('[""]')).toEqual([]);
});
