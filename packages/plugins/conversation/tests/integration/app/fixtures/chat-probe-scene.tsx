/**
 * The browser entry for "I can't scroll up further": the REAL `Transcript` and the REAL conversation-log history
 * over invented typed rows, with older pages and an around read of one record by its id.
 *
 * The conversation is `TOTAL` records: questions, answers, and runs of tool calls that collapse into one
 * row, so many pages add only a few rows to see. Every older page takes `DELAY_MS`, as a relay would.
 * `window.__holdOlder()` holds the next older page until `window.__releaseOlder()`, so the loading state
 * can be seen; `window.__appendMessages(n)` lands `n` new records at the tail while older ones are held.
 *
 * `window.__failOlder()` makes the next older page fail; `window.__olderPresses` lists, for every older page read, whether
 * it was a person's press (`false`, a button) or the page's own read (`null`, the reader scrolling near the top).
 *
 * `?search=1` puts the chat's search bar over it, searching the same conversation the way `conversation-search`
 * does: the newest rows first, by record id (these rows come from an entries-based harness: none has a usable file place).
 *
 *   ?theme=<family>-<mode>
 */

import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { LoadingBarHost, type ReadPress } from '@ferretry/app/ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChatSearch, type ChatSearchPort } from '../../../../app/search/chat-search.tsx';
import type { ConversationSearchHit } from '../../../../app/search/chat-search-model.ts';
import { createRoot } from 'react-dom/client';
import {
  ConversationHistory,
  type ConversationQuery,
  type ConversationPage,
} from '../../../../app/chat/conversation-history.ts';
import { ConversationProjection } from '../../../../app/chat/conversation-projection.ts';
import type { ChatLogRow } from '../../../../app/chat/conversation-rows.ts';
import { timedRow } from '../../../support/chat-log-rows.ts';
import { JsonValueSchema } from '@ferretry/std';
import { Transcript } from '../../../../app/chat/transcript.tsx';
import type { TranscriptHistoryControl } from '../../../../app/chat/transcript-history-row.tsx';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';

type TranscriptHistoryStatus = TranscriptHistoryControl['status'];

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

declare global {
  interface Window {
    __holdOlder: () => void;
    __releaseOlder: () => void;
    __appendMessages: (count: number) => void;
    __failOlder: () => void;
    __olderPresses: (false | null)[];
    __historyStatus: TranscriptHistoryStatus;
    __historyQuestions: () => readonly number[];
    __pagesRead: number;
    __olderHeld: boolean;
  }
}

const TOTAL = 1_500;
const FERRET = FerretIdSchema.parse('s');
const STRIDE = 100;
const DELAY_MS = 60;
let count = TOTAL;

const IDENTITY = '0123456789abcdef';
/** A question, an answer or a call/result, already normalized by its producer. */
const record = (index: number): ChatLogRow => {
  const at = Date.UTC(2026, 9, 18) + index * 7_000;
  const source = { via: 'transcript' as const, identity: IDENTITY, offset: index * STRIDE, length: STRIDE };
  const turn = index % 10;
  if (turn === 0) return timedRow(index, 'user', `Question ${index}: what does step ${index} change?`, at, { source });
  if (turn < 7)
    return turn % 2 === 1
      ? timedRow(index, 'tool-call', JSON.stringify({ command: `rg -n step${index} packages` }), at, {
          source,
          tool: { id: `call:${index}`, name: 'Bash' },
        })
      : timedRow(index, 'tool-result', 'ok', at, { source, tool: { id: `call:${index - 1}`, name: 'Bash' } });
  return timedRow(
    index,
    'assistant-text',
    `Answer ${index}. Step ${index} changes the parser.` + (index === 1499 ? ' https://example.com/LONGLINK' + 'x'.repeat(180) + ' and ' + 'y'.repeat(120) + '\n\n| What | Who brings it | How many | When it arrives | Neighbourhood | Responsibility | Where it goes |\n| --- | --- | --- | --- | --- | --- | --- |\n| Tables | The school | 12 | Friday, 4 PM | Cobblestones | Housekeeping | Along the north side of the neighbourhood |\n| Bread | https://example.com/list/of/everything/the/bakery/brings | 60 | Saturday, 10 AM | Waterfront | Refreshments | The long table |' : ''),
    at,
    { source },
  );
};
const rows = (from: number, end: number) => Array.from({ length: end - from }, (_, index) => record(from + index));
const sequence = (id: string): number => Number(id.slice(id.indexOf(':') + 1));
const version = (cursor: string): number => Number(cursor.split('.').at(-1));

let hold: { promise: Promise<void>; release: () => void } | undefined;
/** The release of the last hold, kept after the page has taken the hold itself. */
let release: () => void = () => undefined;
window.__holdOlder = () => {
  const promise = new Promise<void>(resolve => {
    release = resolve;
  });
  hold = { promise, release };
};
window.__releaseOlder = () => release();
window.__pagesRead = 0;
window.__olderHeld = false;
window.__olderPresses = [];
let failNext = false;
window.__failOlder = () => {
  failNext = true;
};

const page = async (query: ConversationQuery, press: ReadPress = {}): Promise<ConversationPage> => {
  window.__pagesRead += 1;
  window.__olderPresses.push(press.quiet === false ? false : null);
  await new Promise(resolve => setTimeout(resolve, DELAY_MS));
  if (failNext) {
    failNext = false;
    throw new Error('the machine did not answer');
  }
  if (hold !== undefined) {
    const held = hold;
    hold = undefined;
    window.__olderHeld = true;
    try {
      await held.promise;
    } finally {
      window.__olderHeld = false;
    }
  }
  const end = Math.min(
    query.beforeId === undefined
      ? query.before === undefined
        ? count
        : version(query.before)
      : sequence(query.beforeId),
    count,
  );
  const from =
    query.afterId !== undefined
      ? sequence(query.afterId) + 1
      : query.after !== undefined
        ? version(query.after) + 1
        : Math.max(0, end - 200);
  const down = query.afterId !== undefined || query.after !== undefined;
  const last = down ? Math.min(count, from + 200) : end;
  return {
    rows: rows(from, last),
    next: down ? (last < count ? `1.${last - 1}` : null) : from > 0 ? `1.${from}` : null,
    below: down ? (last < count ? 'more' : 'start') : from > 0 ? 'more' : 'start',
    head: { epoch: 1, seq: count - 1 },
  };
};

/** Every record that says `query`, as `conversation-search` answers: the NEWEST first, each by its record id (one page: the fixture has at most a few dozen). */
const searchRecords: ChatSearchPort['search'] = async (query, options) => {
  const needle = query.toLowerCase();
  const hits: ConversationSearchHit[] = [];
  for (let index = count - 1; index >= 0; index -= 1) {
    const row = record(index);
    const tool = row.kind === 'tool-call' || row.kind === 'tool-result';
    if (tool && !options.tools) continue;
    if (options.who === 'me' && row.kind !== 'user') continue;
    if (options.who === 'agent' && row.kind !== 'assistant-text') continue;
    const body = row.text ?? '';
    if (body.toLowerCase().includes(needle))
      hits.push({ recordId: row.id, version: { epoch: 1, seq: index }, kind: row.kind, snippet: body });
  }
  return { v: 1 as const, ferret: FERRET, query, hits, more: null, scanned: count };
};

function Scene() {
  const [entries, setEntries] = useState<readonly TranscriptEntry[]>([]);
  const [status, setStatus] = useState<TranscriptHistoryStatus>('unavailable');
  const [control, setControl] = useState<ConversationHistory | null>(null);
  useEffect(() => {
    const refresh = new ConversationHistory({
      page,
      around: async place => {
        // A search hit names its record: no file place is read (an entries-based harness has none).
        const index =
          'recordId' in place
            ? sequence(place.recordId)
            : place.identity === IDENTITY
              ? place.offset / STRIDE
              : Number.NaN;
        if (Number.isNaN(index)) throw new Error('This match is in an earlier file of this conversation.');
        const from = Math.max(0, index - 10),
          end = Math.min(count, index + 11);
        return {
          rows: rows(from, end),
          hit: record(index).id,
          first: `1.${from}`,
          last: `1.${end - 1}`,
          above: end < count ? 'more' : 'head',
          below: from > 0 ? 'more' : 'start',
          next: from > 0 ? `1.${from}` : null,
          head: { epoch: 1, seq: count - 1 },
        };
      },
    });
    window.__historyQuestions = () =>
      refresh
        .get()
        .rows.flatMap(row => (row.kind === 'user' ? [Number(/^Question (\d+):/.exec(row.text ?? '')?.[1])] : []));
    const projection = new ConversationProjection();
    const unsubscribe = refresh.subscribe(() => {
      const next = refresh.get();
      setEntries(projection.project(next.rows));
      window.__historyStatus = next.history;
      setStatus(next.history);
    });
    const accept = () =>
      refresh.accept({
        id: 'conversation:s',
        generation: 0,
        status: 'live',
        value: JsonValueSchema.parse(rows(Math.max(0, count - 200), count)),
        version: { epoch: 1, seq: count - 1 },
        asOf: 0,
        more: count > 200,
        gaps: [],
      });
    setControl(refresh);
    accept();
    window.__appendMessages = added => {
      count += added;
      accept();
    };
    return () => {
      unsubscribe();
      refresh.stop();
    };
  }, []);
  const transcript = useRef<HTMLDivElement | null>(null);
  const search = useMemo<ChatSearchPort | undefined>(
    () =>
      control === null
        ? undefined
        : { search: searchRecords, reach: async recordId => await control.reach({ recordId }) },
    [control],
  );
  const history = useMemo<TranscriptHistoryControl>(
    () => ({ status, loadOlder: press => void control?.loadOlder(press) }),
    [control, status],
  );
  return (
    <div className="kt-chat-surface scene-chat">
      <LoadingBarHost />
      {params.get('search') === '1' && search !== undefined ? (
        <ChatSearch agentName="Lizzette" onClose={() => undefined} port={search} transcript={transcript} />
      ) : null}
      <div className="scene-messages" ref={transcript}>
        <Transcript agentName="Lizzette" daemonId="d" entries={entries} history={history} sessionId="s" />
      </div>
    </div>
  );
}

const root = document.getElementById('root');
if (root !== null) createRoot(root).render(<Scene />);
