/**
 * SEARCH WITHIN A CONVERSATION — the pure half: what the bar says, which match is current, and which rows hold it.
 *
 * The daemon searches the Tail's LOG (`GET /v1/ferrets/:ferretId/conversation-search`), not just what the chat has
 * loaded, and answers a page of hits NEWEST first with the id of each row. The chat starts at the newest hit — the one
 * nearest what the reader was looking at — and ↑ walks back in time (down the list), ↓ forward. Stepping older past the
 * last loaded hit asks for the next page while the daemon said there is more, and never loops by itself. Jumping to a
 * hit loads the rows around its record id (`conversation-around?recordId=`), then scrolls to the row that stands for it.
 */

/** Whose words are searched: everyone's, the owner's own, or the agent's. */
export type ChatSearchWho = 'all' | 'me' | 'agent';

/** One place the words were found: the record's id and a snippet of its masked words around the first match. */
export interface ConversationSearchHit {
  readonly recordId: string;
  readonly version: { readonly epoch: number; readonly seq: number };
  readonly kind: string;
  readonly snippet: string;
  readonly at?: string | undefined;
}

/** One page of a search (`GET /v1/ferrets/:ferretId/conversation-search`). */
export interface ConversationSearch {
  readonly v: 1;
  readonly ferret: string;
  readonly query: string;
  /** Newest first. */
  readonly hits: readonly ConversationSearchHit[];
  /** Where the next, older page starts (send it as `before`); `null`: the start of the log was reached. */
  readonly more: string | null;
  readonly scanned: number;
}

/** How long typing settles before a search is asked, so a word is one search rather than one a letter. */
export const CHAT_SEARCH_SETTLE_MS = 300;

export interface ChatSearchState {
  readonly query: string;
  readonly who: ChatSearchWho;
  /** Tool calls and their results are searched too. */
  readonly tools: boolean;
  readonly status: 'idle' | 'searching' | 'done' | 'error';
  /** The hits loaded so far, newest first. */
  readonly matches: readonly ConversationSearchHit[];
  /** The cursor of the next, older page, or `null` when the whole log has been looked through. */
  readonly more: string | null;
  /** The next page is being asked for. */
  readonly loadingMore: boolean;
  /** Which match is current (an index into `matches`), or `null` when there are none. */
  readonly current: number | null;
  /** Why the last search failed, in its own words. */
  readonly error: string | null;
}

export const EMPTY_CHAT_SEARCH: ChatSearchState = {
  query: '',
  who: 'all',
  tools: false,
  status: 'idle',
  matches: [],
  more: null,
  loadingMore: false,
  current: null,
  error: null,
};

/** A search's first answer applied: the newest hit is current. */
export const withResults = (state: ChatSearchState, answer: ConversationSearch): ChatSearchState => ({
  ...state,
  status: 'done',
  matches: answer.hits,
  more: answer.more,
  loadingMore: false,
  current: answer.hits.length === 0 ? null : 0,
  error: null,
});

/**
 * The next, older page applied: its hits join the end of the list (one a page repeats is not added again). If the reader was
 * waiting at the last hit, or had none yet, the first new hit is current.
 */
export const withMore = (state: ChatSearchState, answer: ConversationSearch): ChatSearchState => {
  const known = new Set(state.matches.map(match => match.recordId));
  const added = answer.hits.filter(hit => !known.has(hit.recordId));
  const waiting = state.current === null || state.current === state.matches.length - 1;
  return {
    ...state,
    matches: [...state.matches, ...added],
    more: answer.more,
    loadingMore: false,
    current: added.length > 0 && waiting ? (state.current === null ? 0 : state.matches.length) : state.current,
  };
};

/** The next match back in time (`older`) or forward, wrapping at either end of what is loaded. */
export const stepMatch = (state: ChatSearchState, direction: 'older' | 'newer'): ChatSearchState => {
  const count = state.matches.length;
  if (count === 0 || state.current === null) return state;
  // Past the last loaded hit with more behind it, the step waits for the next page (`wantsMore`) rather than wrapping.
  if (direction === 'older' && state.current === count - 1 && state.more !== null) return state;
  const current = direction === 'older' ? (state.current + 1) % count : (state.current + count - 1) % count;
  return { ...state, current };
};

/** Whether stepping `direction` should ask for the next page: older, at the last loaded hit (or with none), more left, none in flight. */
export const wantsMore = (state: ChatSearchState, direction: 'older' | 'newer'): boolean =>
  direction === 'older' &&
  state.more !== null &&
  !state.loadingMore &&
  state.status === 'done' &&
  (state.current === null || state.current === state.matches.length - 1);

/**
 * What the bar says about the matches: "3 of 27", "No matches", "Searching…". While the log has older rows not yet looked
 * through, the count says so with a "+".
 */
export const matchLabel = (state: ChatSearchState): string => {
  if (state.query.trim() === '') return '';
  if (state.status === 'searching' || state.loadingMore) return 'Searching…';
  if (state.status === 'error') return 'Search failed';
  if (state.current === null) return state.more === null ? 'No matches' : 'No matches yet';
  return `${String(state.current + 1)} of ${String(state.matches.length)}${state.more === null ? '' : '+'}`;
};

/** The current match, if any. */
export const currentMatch = (state: ChatSearchState): ConversationSearchHit | undefined =>
  state.current === null ? undefined : state.matches[state.current];

/** The record ids a row says it stands for (`data-transcript-records`: space-joined). */
export const recordsOf = (attribute: string | undefined): readonly string[] =>
  (attribute ?? '').split(' ').filter(id => id !== '');

/** Every place `query` occurs in `text`, case-insensitively, as `[start, end)` pairs. */
export const occurrences = (text: string, query: string): readonly (readonly [number, number])[] => {
  const needle = query.toLowerCase();
  if (needle === '') return [];
  const haystack = text.toLowerCase();
  // Lower-casing can change a string's length; only a string it leaves the same length maps back.
  if (haystack.length !== text.length) return [];
  const found: (readonly [number, number])[] = [];
  let at = haystack.indexOf(needle);
  while (at >= 0) {
    found.push([at, at + needle.length]);
    at = haystack.indexOf(needle, at + needle.length);
  }
  return found;
};
