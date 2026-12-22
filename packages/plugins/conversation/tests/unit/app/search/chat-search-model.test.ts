import { describe, expect, test } from 'bun:test';
import {
  type ChatSearchState,
  type ConversationSearch,
  currentMatch,
  EMPTY_CHAT_SEARCH,
  matchLabel,
  occurrences,
  recordsOf,
  stepMatch,
  wantsMore,
  withMore,
  withResults,
} from '../../../../app/search/chat-search-model.ts';

const hit = (seq: number) => ({
  recordId: `r${String(seq)}`,
  version: { epoch: 1, seq },
  kind: 'assistant-text',
  snippet: `row ${String(seq)}`,
});
/** A page of hits, NEWEST first, as the daemon answers them; `more` is the cursor of the next page. */
const answer = (seqs: readonly number[], more: string | null = null): ConversationSearch => ({
  v: 1,
  ferret: 'f1',
  hits: seqs.map(hit),
  more,
  scanned: seqs.length,
});
const searched = (seqs: readonly number[], more: string | null = null): ChatSearchState =>
  withResults({ ...EMPTY_CHAT_SEARCH, query: 'q', status: 'searching' }, answer(seqs, more));

describe('the chat search model', () => {
  test('starts at the NEWEST match, which the daemon gives first', () => {
    const state = searched([30, 20, 10]);
    expect(state.current).toBe(0);
    expect(currentMatch(state)?.recordId).toBe('r30');
    expect(matchLabel(state)).toBe('1 of 3');
  });

  test('walks back in time (older = further down the list) and forward, wrapping at either end of what is loaded', () => {
    const state = searched([30, 20, 10]);
    expect(stepMatch(state, 'older').current).toBe(1);
    expect(stepMatch(stepMatch(state, 'older'), 'older').current).toBe(2);
    expect(stepMatch(stepMatch(stepMatch(state, 'older'), 'older'), 'older').current).toBe(0);
    expect(stepMatch(state, 'newer').current).toBe(2);
    expect(stepMatch(stepMatch(state, 'older'), 'newer').current).toBe(0);
  });

  test('has nothing to step through when there is no match', () => {
    const state = searched([]);
    expect(state.current).toBeNull();
    expect(stepMatch(state, 'older')).toBe(state);
    expect(currentMatch(state)).toBeUndefined();
    expect(matchLabel(state)).toBe('No matches');
  });

  test('says what it is doing, and marks a count it has not finished with a "+"', () => {
    expect(matchLabel(EMPTY_CHAT_SEARCH)).toBe('');
    expect(matchLabel({ ...EMPTY_CHAT_SEARCH, query: 'q', status: 'searching' })).toBe('Searching…');
    expect(matchLabel({ ...EMPTY_CHAT_SEARCH, query: 'q', status: 'error' })).toBe('Search failed');
    expect(matchLabel(searched([2, 1], '1.1'))).toBe('1 of 2+');
    expect(matchLabel({ ...searched([2, 1], '1.1'), loadingMore: true })).toBe('Searching…');
    // No hit yet but older rows are still to be looked through: not "No matches".
    expect(matchLabel(searched([], '1.500'))).toBe('No matches yet');
  });

  test('asks for the next page only when the reader steps OLDER past the last loaded hit and more is left', () => {
    const state = searched([30, 20], '1.5');
    expect(wantsMore(state, 'older')).toBe(false);
    const last = stepMatch(state, 'older');
    expect(last.current).toBe(1);
    expect(wantsMore(last, 'older')).toBe(true);
    expect(wantsMore(last, 'newer')).toBe(false);
    // The step itself does not wrap past the last hit while there is more to fetch: it waits for the page.
    expect(stepMatch(last, 'older')).toBe(last);
    expect(wantsMore({ ...last, loadingMore: true }, 'older')).toBe(false);
    expect(wantsMore({ ...last, more: null }, 'older')).toBe(false);
    expect(stepMatch({ ...last, more: null }, 'older').current).toBe(0);
    // A page with no hit but more behind it is asked for too, from either arrow.
    expect(wantsMore(searched([], '1.500'), 'older')).toBe(true);
  });

  test('a next page is appended after the loaded hits and the reader lands on its first (older) hit', () => {
    const state = stepMatch(searched([30, 20], '1.5'), 'older');
    const next = withMore(state, answer([10, 5], null));
    expect(next.matches.map(match => match.recordId)).toEqual(['r30', 'r20', 'r10', 'r5']);
    expect(next.current).toBe(2);
    expect(next.more).toBeNull();
    expect(next.loadingMore).toBe(false);
    expect(matchLabel(next)).toBe('3 of 4');
  });

  test('a next page with no new hit keeps the place, and says more while more is left; a page of repeats adds nothing', () => {
    const state = stepMatch(searched([30, 20], '1.5'), 'older');
    const empty = withMore(state, answer([], '1.2'));
    expect(empty.current).toBe(1);
    expect(empty.more).toBe('1.2');
    expect(matchLabel(empty)).toBe('2 of 2+');
    const again = withMore(state, answer([20], null));
    expect(again.matches).toHaveLength(2);
    expect(again.current).toBe(1);
    const first = withMore(searched([], '1.500'), answer([7], null));
    expect(first.current).toBe(0);
    expect(currentMatch(first)?.recordId).toBe('r7');
  });

  test('the rows a record ids attribute names', () => {
    expect(recordsOf('a b  c')).toEqual(['a', 'b', 'c']);
    expect(recordsOf(undefined)).toEqual([]);
    expect(recordsOf('')).toEqual([]);
  });

  test('finds every occurrence, in any case', () => {
    expect(occurrences('The parser, the PARSER.', 'parser')).toEqual([
      [4, 10],
      [16, 22],
    ]);
    expect(occurrences('anything', '')).toEqual([]);
    // The daemon's matcher decides: a letter that folds only by Unicode rules (Kelvin sign for k) is not a match, Σ and σ are.
    expect(occurrences('İstanbul parser', 'parser')).toEqual([[9, 15]]);
    expect(occurrences('\u212Aernel kernel', 'kernel')).toEqual([[7, 13]]);
    expect(occurrences('ΟΣ', 'οσ')).toEqual([[0, 2]]);
  });
});
