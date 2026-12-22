import type { PluginClient } from '@ferretry/kernel/manifest';
import { z } from 'zod';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import {
  CHAT_SEARCH_SETTLE_MS,
  type ChatSearchState,
  type ChatSearchWho,
  currentMatch,
  EMPTY_CHAT_SEARCH,
  matchLabel,
  occurrences,
  recordsOf,
  stepMatch,
  type ConversationSearch,
  wantsMore,
  withMore,
  withResults,
} from './chat-search-model.ts';
import { searchPattern } from '../../contract/search-pattern.ts';
import { isStaged, STAGED_MARKER_CLASS } from '../chat/transcript-staging.ts';
import './chat-search.css';

/** What the chat's search needs from the daemon and from the chat's history. */
export interface ChatSearchPort {
  /** One page of the conversation searched, newest first (`GET /v1/ferrets/:ferretId/conversation-search`, {@link conversationSearchOf}). */
  readonly search: (
    query: string,
    options: {
      readonly who: ChatSearchWho;
      readonly tools: boolean;
      /** The `more` of the page before: where the next, older page starts. */
      readonly before: string | undefined;
      readonly signal: AbortSignal;
    },
  ) => Promise<ConversationSearch>;
  /** Load the chat's history around the record `recordId` (a search hit's id); `false` when it cannot. */
  readonly reach: (recordId: string) => Promise<boolean>;
}

/** How many frames a jump waits for the rows it loaded to be drawn. */
const ROW_WAIT_FRAMES = 60;

/** The highlight names the stylesheet paints (`::highlight(...)`). */
const ALL = 'fy-search';
const CURRENT = 'fy-search-current';

/** The CSS Custom Highlight API, where the browser has it. */
const highlights = (): { set(name: string, value: unknown): void; delete(name: string): void } | undefined => {
  const registry = (globalThis.CSS as { highlights?: unknown } | undefined)?.highlights;
  return typeof globalThis.Highlight === 'function' && registry !== undefined
    ? (registry as { set(name: string, value: unknown): void; delete(name: string): void })
    : undefined;
};

/** Are rows of the transcript in `root` held back, not yet on screen? */
const rowsStaged = (root: HTMLElement): boolean => root.querySelector(`.${STAGED_MARKER_CLASS}`) !== null;

/**
 * The row on screen that stands for the record `recordId` (`data-transcript-records`), never one still held back; `undefined`: none is
 * drawn. A record can be drawn as SEVERAL bubbles (combined peer deliveries share one id): the one whose words hold `query` is the
 * match, and only when none does (the words are in a part the row does not show) is it the first.
 */
const rowOfRecord = (root: HTMLElement, recordId: string, query: string): HTMLElement | undefined => {
  const drawn = [...root.querySelectorAll<HTMLElement>('[data-transcript-records]')].filter(row => {
    if (!recordsOf(row.dataset.transcriptRecords).includes(recordId)) return false;
    const content = row.closest('.fy-transcript-content');
    return content === null || !isStaged(row, content);
  });
  const matcher = query === '' ? undefined : searchPattern(query);
  return (matcher === undefined ? undefined : drawn.find(row => matcher.test(row.textContent ?? ''))) ?? drawn[0];
};

/**
 * Paints every occurrence of `query` in the transcript, and the current row's more strongly — as ranges
 * over the text nodes React already drew, never by changing them, so nothing is re-rendered and no markup
 * is written. A browser without the API still gets the current row marked.
 */
const paint = (root: HTMLElement, query: string, current: HTMLElement | undefined): void => {
  for (const marked of root.querySelectorAll('[data-search-current]')) marked.removeAttribute('data-search-current');
  current?.setAttribute('data-search-current', '');
  const registry = highlights();
  if (registry === undefined) return;
  const all: Range[] = [];
  const near: Range[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    for (const [start, end] of occurrences(node.textContent ?? '', query)) {
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      (current?.contains(node) === true ? near : all).push(range);
    }
  }
  registry.set(ALL, new Highlight(...all));
  registry.set(CURRENT, new Highlight(...near));
};

const unpaint = (root: HTMLElement | null): void => {
  for (const marked of root?.querySelectorAll('[data-search-current]') ?? [])
    marked.removeAttribute('data-search-current');
  highlights()?.delete(ALL);
  highlights()?.delete(CURRENT);
};

/**
 * Brings `row` to the middle of the transcript's scroller — or its top, when it is taller than the
 * screen — as the READER's scroll: a wheel event first, so the chat stops following the tail and the
 * next message to arrive does not pull the reader away from the match.
 */
const reveal = (scroller: HTMLElement, row: HTMLElement): void => {
  scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -1 }));
  const box = scroller.getBoundingClientRect();
  const place = row.getBoundingClientRect();
  const margin = 48;
  const centred = place.top - box.top - (scroller.clientHeight - place.height) / 2;
  const top = place.height > scroller.clientHeight - 2 * margin ? place.top - box.top - margin : centred;
  scroller.scrollTop += top;
  // Said at once rather than when the browser gets round to it: a pin for content that lands first would
  // otherwise put a still-following chat back at its tail.
  scroller.dispatchEvent(new Event('scroll'));
};

export interface ChatSearchProps {
  readonly port: ChatSearchPort;
  /** The element holding the transcript (`.fy-transcript` inside it is the scroller). */
  readonly transcript: RefObject<HTMLElement | null>;
  /** The agent's name, for the "only the agent's messages" filter. */
  readonly agentName: string;
  readonly onClose: () => void;
  /** Bumped to put the caret back in the box (Ctrl/Cmd-F while it is open). */
  readonly focusSignal?: number;
}

/**
 * The chat's search bar: a box, "3 of 27", ↑ and ↓, and who and what to search. It searches the whole
 * conversation, jumps to a match by loading the history back to it, and paints every match in place.
 */
export function ChatSearch({ port, transcript, agentName, onClose, focusSignal = 0 }: ChatSearchProps) {
  const [state, setState] = useState<ChatSearchState>(EMPTY_CHAT_SEARCH);
  const [unreached, setUnreached] = useState(false);
  const input = useRef<HTMLInputElement | null>(null);
  /** What the handlers read: the newest state, and the page in flight (a new search abandons it). */
  const latest = useRef(state);
  latest.current = state;
  const paging = useRef<AbortController | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the signal is the trigger
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [focusSignal]);

  // ---- ASK: once typing settles, and again for a change of who or what; a newer ask aborts an older one.
  useEffect(() => {
    const query = state.query.trim();
    if (query === '') {
      setState(current => ({ ...EMPTY_CHAT_SEARCH, who: current.who, tools: current.tools }));
      return;
    }
    const abort = new AbortController();
    paging.current?.abort();
    setState(current => ({ ...current, status: 'searching', loadingMore: false }));
    const timer = setTimeout(() => {
      port
        .search(query, { who: state.who, tools: state.tools, before: undefined, signal: abort.signal })
        .then(answer => {
          if (!abort.signal.aborted) setState(current => withResults(current, answer));
        })
        .catch((reason: unknown) => {
          if (abort.signal.aborted) return;
          setState(current => ({
            ...current,
            status: 'error',
            matches: [],
            more: null,
            current: null,
            error: reason instanceof Error ? reason.message : String(reason),
          }));
        });
    }, CHAT_SEARCH_SETTLE_MS);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [port, state.query, state.who, state.tools]);

  // ---- JUMP: load the history back to the current match, then bring its row into view and paint.
  const match = currentMatch(state);
  useEffect(() => {
    const root = transcript.current;
    if (root === null) return;
    if (match === undefined) {
      unpaint(root);
      setUnreached(false);
      return;
    }
    let live = true;
    void port
      .reach(match.recordId)
      .catch(() => false)
      .then(reached => {
        if (!live) return;
        // The pages it loaded are drawn when React commits them, which may be a frame or two later: the row
        // is looked for each frame until the drawn rows reach back to the match, or the wait runs out.
        let frames = 0;
        const look = (): void => {
          if (!live) return;
          root
            .querySelector('.fy-transcript')
            ?.dispatchEvent(new CustomEvent('conversation-reveal', { detail: { recordId: match.recordId } }));
          const row = reached ? rowOfRecord(root, match.recordId, state.query.trim()) : undefined;
          if (row === undefined && reached && frames < ROW_WAIT_FRAMES) {
            // A page held back until its rows are read (`transcript-staging.ts`) is waited for without counting: it is shown
            // within its own patience.
            if (!rowsStaged(root)) frames += 1;
            requestAnimationFrame(look);
            return;
          }
          const scroller = root.querySelector<HTMLElement>('.fy-transcript');
          if (row !== undefined && scroller !== null) reveal(scroller, row);
          paint(root, state.query.trim(), row);
          setUnreached(!reached || row === undefined);
        };
        requestAnimationFrame(look);
      });
    return () => {
      live = false;
    };
  }, [match, port, state.query, transcript]);

  // ---- KEEP PAINTED as rows arrive or re-render, and wipe the paint when the bar closes.
  useEffect(() => {
    const root = transcript.current;
    if (root === null || match === undefined || typeof MutationObserver === 'undefined') return;
    let frame: number | undefined;
    const observer = new MutationObserver(() => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        paint(root, state.query.trim(), root.querySelector<HTMLElement>('[data-search-current]') ?? undefined);
      });
    });
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [match, state.query, transcript]);
  useEffect(() => () => unpaint(transcript.current), [transcript]);

  const step = useCallback(
    (direction: 'older' | 'newer') => {
      const now = latest.current;
      // Past the last loaded hit with older rows still to look through: ONE page is asked for, here, by the reader's own step.
      if (wantsMore(now, direction)) {
        const abort = new AbortController();
        paging.current = abort;
        setState(current => ({ ...current, loadingMore: true }));
        port
          .search(now.query.trim(), {
            who: now.who,
            tools: now.tools,
            before: now.more ?? undefined,
            signal: abort.signal,
          })
          .then(answer => {
            if (!abort.signal.aborted) setState(current => withMore(current, answer));
          })
          .catch((reason: unknown) => {
            if (abort.signal.aborted) return;
            setState(current => ({
              ...current,
              loadingMore: false,
              status: 'error',
              error: reason instanceof Error ? reason.message : String(reason),
            }));
          });
        return;
      }
      setState(current => stepMatch(current, direction));
    },
    [port],
  );
  useEffect(() => () => paging.current?.abort(), []);
  const setWho = (who: ChatSearchWho): void => setState(current => ({ ...current, who }));
  const label = matchLabel(state);
  const none = state.current === null;
  const lookingBack = none && state.more === null;

  return (
    <search aria-label="Search this conversation" className="fy-chat-search">
      <div className="fy-chat-search__row">
        <Search aria-hidden="true" className="fy-chat-search__icon" size={14} />
        <input
          aria-label="Search this conversation"
          className="fy-chat-search__input"
          enterKeyHint="search"
          onChange={event => {
            const query = event.currentTarget.value;
            setState(current => ({ ...current, query }));
          }}
          onKeyDown={event => {
            if (event.key === 'Escape') {
              event.preventDefault();
              onClose();
            } else if (event.key === 'Enter') {
              event.preventDefault();
              step(event.shiftKey ? 'newer' : 'older');
            }
          }}
          placeholder="Search this conversation"
          ref={input}
          type="search"
          value={state.query}
        />
        <div className="fy-chat-search__navigation">
          <span aria-live="polite" className="fy-chat-search__count" data-search-status={state.status}>
            {label}
          </span>
          <button
            aria-label="Previous match (older)"
            className="fy-chat-search__button"
            disabled={lookingBack}
            onClick={() => step('older')}
            title="Previous match (Enter)"
            type="button"
          >
            <ChevronUp aria-hidden="true" size={16} />
          </button>
          <button
            aria-label="Next match (newer)"
            className="fy-chat-search__button"
            disabled={none}
            onClick={() => step('newer')}
            title="Next match (Shift+Enter)"
            type="button"
          >
            <ChevronDown aria-hidden="true" size={16} />
          </button>
          <button
            aria-label="Close search"
            className="fy-chat-search__button"
            onClick={onClose}
            title="Close (Esc)"
            type="button"
          >
            <X aria-hidden="true" size={16} />
          </button>
        </div>
      </div>
      <div className="fy-chat-search__filters">
        <fieldset className="fy-chat-search__who">
          <legend className="sr-only">Whose messages</legend>
          {(
            [
              ['all', 'Everyone'],
              ['me', 'Only mine'],
              ['agent', `Only ${agentName === '' ? 'the ferret' : agentName}`],
            ] as const
          ).map(([who, words]) => (
            <button
              aria-pressed={state.who === who}
              className="fy-chat-search__chip"
              key={who}
              onClick={() => setWho(who)}
              type="button"
            >
              {words}
            </button>
          ))}
        </fieldset>
        <button
          aria-pressed={state.tools}
          className="fy-chat-search__chip"
          data-search-tools=""
          onClick={() => setState(current => ({ ...current, tools: !current.tools }))}
          type="button"
        >
          Tools
        </button>
      </div>
      {state.status === 'error' && state.error !== null ? (
        <p className="fy-chat-search__note" role="alert">
          {state.error}
        </p>
      ) : unreached && match !== undefined ? (
        <p className="fy-chat-search__note">
          That match is further back than the chat can load right now. Its words: “{match.snippet}”
        </p>
      ) : null}
    </search>
  );
}

/** A page of the search as the daemon answers it (`GET /v1/ferrets/:ferretId/conversation-search`). */
const SearchSchema = z.strictObject({
  v: z.literal(1),
  ferret: z.string().min(1),
  hits: z.array(
    z.strictObject({
      recordId: z.string().min(1),
      version: z.strictObject({ epoch: z.number().int().nonnegative(), seq: z.number().int().nonnegative() }),
      kind: z.string().min(1),
      snippet: z.string(),
      at: z.string().optional(),
    }),
  ),
  more: z
    .string()
    .regex(/^\d+\.\d+$/u)
    .nullable(),
  scanned: z.number().int().nonnegative(),
});

/**
 * The daemon half of a {@link ChatSearchPort}: `GET /v1/ferrets/:ferretId/conversation-search` through the half's client, parsed
 * with the answer's schema. The `reach` half is the chat's own (it owns the history it loads around a hit).
 */
export const conversationSearchOf =
  (client: Pick<PluginClient, 'call'>, ferretId: string): ChatSearchPort['search'] =>
  async (query, { who, tools, before, signal }) => {
    const answer = await client.call('GET /v1/ferrets/:ferretId/conversation-search', {
      params: { ferretId },
      query: {
        q: query,
        ...(who === 'all' ? {} : { who }),
        ...(tools ? { tools: 'true' } : {}),
        ...(before === undefined ? {} : { before }),
      },
    });
    if (signal.aborted) throw new DOMException('The search was abandoned.', 'AbortError');
    return SearchSchema.parse(answer);
  };
