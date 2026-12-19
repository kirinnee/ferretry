import { describe, expect, test } from 'bun:test';
import type { LogPageOptions, LogPage as WireLogPage } from '../../../../contract/index.ts';
import { type ChatRefreshEnvironment, startChatRefresh } from '../../../../app/chat/chat-refresh.ts';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
import {
  EMPTY_HISTORY,
  historyLog,
  historyMeetsTail,
  type LogPage,
  oldestStart,
  type TranscriptHistoryStatus,
  withGap,
  withOlder,
  withTail,
} from '../../../../app/chat/transcript-history.ts';
import { ferretView } from '../../../support/app/ferret-view.ts';

/**
 * Scrolling a chat all the way back to its first message.
 *
 * The chat used to hold only a session's newest events, re-read on every poll, so a reader scrolling up
 * met a wall. These cases run the chat's refresh against a daemon that pages like the real one — whole
 * records, `start` offsets, a tail that moves forward as the agent writes — and prove what the reader
 * sees is every message exactly once, in order, however the pages and the polls interleave.
 */

const page = (log: string, start: number, file = 'f1', end = start): LogPage => ({ log, start, end, file });

describe('the history model', () => {
  test('a tail with nothing older held is simply the history', () => {
    const outcome = withTail(EMPTY_HISTORY, page('b', 20));
    expect(outcome).toEqual({ kind: 'applied', history: { ...EMPTY_HISTORY, tail: page('b', 20) } });
  });

  test('an older page goes in front, and the history then ends where that tail began', () => {
    const history = withOlder({ ...EMPTY_HISTORY, tail: page('b', 20) }, page('a', 0), 20);
    expect(historyLog(history)).toBe('a\nb');
    expect(oldestStart(history)).toBe(0);
    expect(history.anchor).toBe(20);
  });

  test('a tail that moved past the held history asks for the gap, and the gap joins them', () => {
    const held = withOlder({ ...EMPTY_HISTORY, tail: page('b', 20) }, page('a', 0), 20);
    expect(withTail(held, page('c', 30))).toEqual({ kind: 'gap', from: 20, before: 30, file: 'f1' });
    const joined = withGap(held, page('b', 20), page('c', 30));
    expect(historyLog(joined)).toBe('a\nb\nc');
    expect(joined.anchor).toBe(30);
  });

  test('a gap that could not be read whole starts the history again at the tail', () => {
    const held = withOlder({ ...EMPTY_HISTORY, tail: page('b', 20) }, page('a', 0), 20);
    expect(withGap(held, page('b', 25), page('c', 30))).toEqual({ ...EMPTY_HISTORY, tail: page('c', 30) });
  });

  test('a tail of another file, or one that begins before the history ends, starts again', () => {
    const held = withOlder({ ...EMPTY_HISTORY, tail: page('b', 20) }, page('a', 0), 20);
    expect(withTail(held, page('x', 20, 'f2'))).toEqual({
      kind: 'applied',
      history: { ...EMPTY_HISTORY, tail: page('x', 20, 'f2') },
    });
    expect(withTail(held, page('x', 10))).toEqual({
      kind: 'applied',
      history: { ...EMPTY_HISTORY, tail: page('x', 10) },
    });
  });

  test('an older page of another file, or for a place the history no longer begins at, is not joined', () => {
    const tailOnly = { ...EMPTY_HISTORY, tail: page('b', 20) };
    expect(withOlder(tailOnly, page('a', 0, 'f2'), 20)).toBe(tailOnly);
    expect(withOlder(tailOnly, page('a', 0), 30)).toBe(tailOnly);
    const held = withOlder(tailOnly, page('a', 10), 20);
    expect(withOlder(held, page('z', 0), 20)).toBe(held);
  });

  test('an older page asked for before the tail moved still joins, and leaves a gap to fill', () => {
    const moved = { ...EMPTY_HISTORY, tail: page('c', 30) };
    const history = withOlder(moved, page('a', 0), 20);
    expect(history.anchor).toBe(20);
    expect(historyMeetsTail(history)).toBe(false);
  });
});

/**
 * A daemon over a transcript of one-line records, each `STRIDE` bytes, paging exactly as the real one
 * does: whole records, the newest `limit` of a range, and a `start` at the range's floor when nothing
 * was dropped.
 */
const STRIDE = 100;

class PagingDaemon {
  count: number;
  file = 'f1';
  readonly calls: LogPageOptions[] = [];
  /** Answers the next older (`before` without `from`) read with this, once. */
  holdOlder: Promise<void> | undefined;
  /** Whether pages say where each line came from, as a daemon with search does. */
  offsets = true;
  failOlder: unknown;
  /** The most events one answer holds whatever `limit` says: the daemon's byte budget cutting a page short. */
  perPage: number | undefined;

  constructor(count: number) {
    this.count = count;
  }

  line(index: number): string {
    const clock = new Date(Date.UTC(2026, 9, 18, 0, 0, 0) + index * 1000).toISOString().slice(11, 19);
    return `[${clock}] user/message: m${String(index)}`;
  }

  async logPage(_id: string, options: LogPageOptions = {}): Promise<WireLogPage> {
    this.calls.push(options);
    if (options.before !== undefined && options.from === undefined) {
      const hold = this.holdOlder;
      this.holdOlder = undefined;
      if (hold !== undefined) await hold;
      if (this.failOlder !== undefined) {
        const failure = this.failOlder;
        this.failOlder = undefined;
        throw failure;
      }
    }
    if (options.file !== undefined && options.file !== this.file)
      throw Object.assign(new Error('stale'), { status: 409, code: 'log_cursor_stale' });
    const limit = Math.min(options.limit ?? 200, this.perPage ?? Number.POSITIVE_INFINITY);
    const size = this.count * STRIDE;
    const before = Math.min(options.before ?? size, size);
    const from = options.from ?? 0;
    const first = Math.ceil(from / STRIDE);
    const end = Math.ceil(before / STRIDE);
    const kept = Math.max(first, end - limit);
    const trimmed = kept > first;
    const indexes = Array.from({ length: end - kept }, (_, offset) => kept + offset);
    return {
      v: 2,
      ferret: 's-1',
      log: indexes.map(index => this.line(index)).join('\n'),
      end: end * STRIDE,
      ...(this.offsets ? { offsets: indexes.map(index => index * STRIDE) } : {}),
      // The tail begins at its first record; a page that dropped nothing begins at its floor.
      start: options.before === undefined || trimmed ? kept * STRIDE : from,
      file: this.file,
    } as WireLogPage;
  }
}

const environment: ChatRefreshEnvironment = {
  visible: () => true,
  setInterval: () => 'timer',
  clearInterval: () => undefined,
  onVisibility: () => () => undefined,
};

const chat = (daemon: PagingDaemon) => {
  let entries: readonly TranscriptEntry[] = [];
  const rows = () => entries;
  const statuses: TranscriptHistoryStatus[] = [];
  const control = startChatRefresh({
    api: {
      get: async () => ferretView('s-1'),
      logPage: async (id: string, options?: LogPageOptions) => await daemon.logPage(id, options),
    },
    ferretId: 's-1',
    environment,
    onTranscript: next => {
      entries = next;
    },
    onHistory: status => statuses.push(status),
    onSession: () => undefined,
    onError: () => undefined,
  });
  return {
    control,
    texts: () => entries.map(entry => entry.text),
    rows,
    status: () => statuses.at(-1),
  };
};

const messages = (from: number, to: number): string[] =>
  Array.from({ length: to - from }, (_, offset) => `m${String(from + offset)}`);

describe('scrolling a chat back to its first message', () => {
  test('loads page after page until the first message, with every message once and in order', async () => {
    const daemon = new PagingDaemon(1_050);
    const view = chat(daemon);
    await view.control.initial;
    expect(view.texts()).toEqual(messages(850, 1_050));
    expect(view.status()).toBe('more');

    let loads = 0;
    while (view.status() === 'more' && loads < 20) {
      await view.control.loadOlder();
      loads += 1;
    }
    view.control.stop();

    expect(view.status()).toBe('start');
    expect(loads).toBe(5);
    expect(view.texts()).toEqual(messages(0, 1_050));
  });

  test('keeps the older history joined while the agent writes, reading only what was appended', async () => {
    const daemon = new PagingDaemon(600);
    const view = chat(daemon);
    await view.control.initial;
    await view.control.loadOlder();
    expect(view.texts()).toEqual(messages(200, 600));

    daemon.count = 650;
    daemon.calls.length = 0;
    await view.control.refresh();
    view.control.stop();

    expect(view.texts()).toEqual(messages(200, 650));
    // One forward read from where the tail ended: the 50 new records, not the tail again.
    expect(daemon.calls).toEqual([{ from: 600 * STRIDE, file: 'f1' }]);
  });

  test('joins an older page that was in flight while the tail moved, without a hole between them', async () => {
    const daemon = new PagingDaemon(600);
    const view = chat(daemon);
    await view.control.initial;
    let release: () => void = () => undefined;
    daemon.holdOlder = new Promise<void>(resolve => {
      release = resolve;
    });
    const loading = view.control.loadOlder();
    expect(view.status()).toBe('loading');

    daemon.count = 640;
    await view.control.refresh();
    release();
    await loading;
    await view.control.refresh();
    view.control.stop();

    expect(view.texts()).toEqual(messages(200, 640));
  });

  test('starts again at the tail when the agent wrote more than a gap can hold', async () => {
    const daemon = new PagingDaemon(600);
    const view = chat(daemon);
    await view.control.initial;
    await view.control.loadOlder();

    daemon.count = 600 + 9_000;
    await view.control.refresh();
    view.control.stop();

    expect(view.texts()).toEqual(messages(9_400, 9_600));
    expect(view.status()).toBe('more');
  });

  test('drops the older history when the session’s transcript became another file', async () => {
    const daemon = new PagingDaemon(600);
    const view = chat(daemon);
    await view.control.initial;
    await view.control.loadOlder();

    daemon.file = 'f2';
    await view.control.refresh();
    expect(view.texts()).toEqual(messages(400, 600));
    view.control.stop();
  });

  test('R266 starts again when an older page is refused because the file changed under it', async () => {
    const daemon = new PagingDaemon(600);
    const view = chat(daemon);
    await view.control.initial;

    daemon.file = 'f2';
    await view.control.loadOlder();
    await view.control.refresh();
    view.control.stop();

    expect(view.texts()).toEqual(messages(400, 600));
    expect(view.status()).toBe('more');
  });

  test('R266 reloads the newest page silently after a stale message cursor is refused', async () => {
    const daemon = new PagingDaemon(600);
    const view = chat(daemon);
    await view.control.initial;
    daemon.count = 650;
    daemon.failOlder = Object.assign(new Error('stale cursor'), { status: 409, code: 'message_cursor_stale' });
    await view.control.loadOlder();
    await view.control.refresh();
    view.control.stop();
    expect(view.texts()).toEqual(messages(450, 650));
    expect(view.status()).toBe('more');
    expect(daemon.calls.at(-1)).toEqual({});
  });

  test('says a failed older page, and loads it when asked again', async () => {
    const daemon = new PagingDaemon(300);
    const view = chat(daemon);
    await view.control.initial;

    daemon.failOlder = new Error('offline');
    await view.control.loadOlder();
    expect(view.status()).toBe('error');

    await view.control.loadOlder();
    view.control.stop();
    expect(view.status()).toBe('start');
    expect(view.texts()).toEqual(messages(0, 300));
  });

  test('a short conversation is already whole: nothing older is offered', async () => {
    const view = chat(new PagingDaemon(30));
    await view.control.initial;
    view.control.stop();
    expect(view.status()).toBe('start');
    expect(view.texts()).toEqual(messages(0, 30));
  });
});

describe('offsets and jumping back to a search hit', () => {
  test('every row carries the byte its record came from, across older pages and gaps', async () => {
    const daemon = new PagingDaemon(600);
    const view = chat(daemon);
    await view.control.initial;
    await view.control.loadOlder();
    daemon.count = 630;
    await view.control.refresh();
    view.control.stop();

    expect(view.rows().map(row => row.offset)).toEqual(
      Array.from({ length: 430 }, (_, index) => (200 + index) * STRIDE),
    );
  });

  test('says nothing of offsets once one page came without them', async () => {
    const daemon = new PagingDaemon(600);
    daemon.offsets = false;
    const view = chat(daemon);
    await view.control.initial;
    await view.control.loadOlder();
    view.control.stop();
    expect(view.rows().every(row => row.offset === undefined)).toBe(true);
  });

  test('loads older pages until the history reaches a hit, in large steps', async () => {
    const daemon = new PagingDaemon(9_000);
    const view = chat(daemon);
    await view.control.initial;
    daemon.calls.length = 0;

    const reached = await view.control.loadUntil(1_000 * STRIDE, 'f1');
    view.control.stop();

    expect(reached).toBe(true);
    expect(view.texts()[0]).toBe('m800');
    expect(daemon.calls.every(call => call.limit === 2_000)).toBe(true);
    expect(view.control.file()).toBe('f1');
  });

  test('is already there for a hit the chat holds, and refuses another file or a failed page', async () => {
    const daemon = new PagingDaemon(600);
    const view = chat(daemon);
    await view.control.initial;

    expect(await view.control.loadUntil(500 * STRIDE, 'f1')).toBe(true);
    expect(await view.control.loadUntil(0, 'f2')).toBe(false);
    daemon.failOlder = new Error('offline');
    expect(await view.control.loadUntil(0, 'f1')).toBe(false);
    view.control.stop();
  });

  test('cannot jump before anything is read', async () => {
    const daemon = new PagingDaemon(600);
    const unread = startChatRefresh({
      api: {
        logPage: async (id, options) => await daemon.logPage(id, options),
        get: async () => ferretView('s-1'),
      },
      ferretId: 's-1',
      environment: { ...environment, visible: () => false },
      onTranscript: () => undefined,
      onSession: () => undefined,
      onError: () => undefined,
    });
    expect(await unread.loadUntil(0, 'f1')).toBe(false);
    expect(unread.file()).toBeUndefined();
    unread.stop();
  });

  test('gives up past its most pages, and on a daemon whose page does not move back', async () => {
    const creeping = (step: number) =>
      startChatRefresh({
        api: {
          logPage: async (_id, options) => ({
            v: 2,
            ferret: 's-1',
            log: options?.before === undefined ? '[00:00:00] user/message: tail' : '',
            start: options?.before === undefined ? 1_000_000 : options.before - step,
            end: options?.before === undefined ? 1_000_001 : options.before,
            file: 'f1',
            offsets: options?.before === undefined ? [1_000_000] : [],
          }),
          get: async () => ferretView('s-1'),
        },
        ferretId: 's-1',
        environment,
        onTranscript: () => undefined,
        onSession: () => undefined,
        onError: () => undefined,
      });
    const slow = creeping(1);
    await slow.initial;
    expect(await slow.loadUntil(0, 'f1')).toBe(false);
    slow.stop();
    const stuck = creeping(0);
    await stuck.initial;
    expect(await stuck.loadUntil(0, 'f1')).toBe(false);
    stuck.stop();
  });
});

describe('reading the transcript forward from the byte the held tail ended at', () => {
  test('a refresh that holds a tail asks from=end and its file, never the whole tail again', async () => {
    const daemon = new PagingDaemon(600);
    const view = chat(daemon);
    await view.control.initial;
    expect(daemon.calls).toEqual([{}]);

    daemon.calls.length = 0;
    await view.control.refresh();
    daemon.count = 603;
    await view.control.refresh();
    view.control.stop();

    // The first answered nothing new; the second moved the cursor to where the first one's end was.
    expect(daemon.calls).toEqual([
      { from: 600 * STRIDE, file: 'f1' },
      { from: 600 * STRIDE, file: 'f1' },
    ]);
    expect(view.texts()).toEqual(messages(400, 603));
  });

  test('a read cut to the newest limit fills the bytes it skipped by the backward reads, in order and once', async () => {
    const daemon = new PagingDaemon(600);
    const view = chat(daemon);
    await view.control.initial;
    await view.control.loadOlder();
    expect(view.texts()).toEqual(messages(200, 600));

    // 600 records since the cursor: the daemon answers the newest 200 and says it began later than `from`.
    daemon.count = 1_200;
    daemon.calls.length = 0;
    await view.control.refresh();
    view.control.stop();

    expect(daemon.calls).toEqual([
      { from: 600 * STRIDE, file: 'f1' },
      { before: 1_000 * STRIDE, from: 600 * STRIDE, limit: 2_000, file: 'f1' },
    ]);
    expect(view.texts()).toEqual(messages(200, 1_200));
  });

  test('a 409 log_cursor_stale drops the history and reads the tail of the new file', async () => {
    const daemon = new PagingDaemon(600);
    const view = chat(daemon);
    await view.control.initial;
    await view.control.loadOlder();

    daemon.file = 'f2';
    daemon.calls.length = 0;
    await view.control.refresh();
    view.control.stop();

    // The forward read was refused (stale), and nothing from the old file is left on screen.
    expect(daemon.calls).toEqual([{ from: 600 * STRIDE, file: 'f1' }, {}]);
    expect(view.texts()).toEqual(messages(400, 600));
  });

  test('a forward read that fails for another reason is the refresh failing, not a silent new tail', async () => {
    const daemon = new PagingDaemon(600);
    const errors: (string | null)[] = [];
    const control = startChatRefresh({
      api: {
        get: async () => ferretView('s-1'),
        logPage: async (id: string, options?: LogPageOptions) => {
          if (options?.from !== undefined) throw new Error('offline');
          return await daemon.logPage(id, options);
        },
      },
      ferretId: 's-1',
      environment,
      onTranscript: () => undefined,
      onSession: () => undefined,
      onError: message => errors.push(message),
    });
    await control.initial;
    await control.refresh();
    control.stop();

    expect(errors.at(-1)).toContain('offline');
    expect(daemon.calls).toEqual([{}]);
  });

  test('the transcript is drawn when its own read lands, while the ledger read is still out', async () => {
    const daemon = new PagingDaemon(600);
    const drawn: string[][] = [];
    const control = startChatRefresh({
      api: {
        get: async () => ferretView('s-1'),
        logPage: async (id: string, options?: LogPageOptions) => await daemon.logPage(id, options),
        // The ledger never answers.
        sends: () => new Promise<never>(() => undefined),
      },
      ferretId: 's-1',
      environment,
      onTranscript: next => drawn.push(next.map(entry => entry.text)),
      onSession: () => undefined,
      onError: () => undefined,
    });
    // Let every read that can answer do so; the refresh as a whole cannot settle.
    await new Promise(resolve => setTimeout(resolve, 20));
    control.stop();

    expect(drawn.at(-1)).toEqual(messages(400, 600));
  });
});

describe('pages the daemon cut short by its byte budget', () => {
  test('scrolling back meets every message once and in order, though no page holds a full limit', async () => {
    const daemon = new PagingDaemon(400);
    daemon.perPage = 60;
    const view = chat(daemon);
    await view.control.initial;
    expect(view.texts()).toEqual(messages(340, 400));

    let loads = 0;
    while (view.status() === 'more' && loads < 20) {
      await view.control.loadOlder();
      loads += 1;
    }
    view.control.stop();

    expect(view.status()).toBe('start');
    expect(loads).toBe(6);
    expect(view.texts()).toEqual(messages(0, 400));
  });

  test('a jump to a hit reads as many cut pages as it takes to reach it', async () => {
    const daemon = new PagingDaemon(900);
    daemon.perPage = 120;
    const view = chat(daemon);
    await view.control.initial;

    const reached = await view.control.loadUntil(100 * STRIDE, 'f1');
    view.control.stop();

    expect(reached).toBe(true);
    const first = Number(view.texts()[0]?.slice(1));
    expect(view.texts()).toEqual(messages(first, 900));
    expect(first).toBeLessThanOrEqual(100);
  });

  test('a forward read cut short fills the bytes it skipped, in several cut reads, in order and once', async () => {
    const daemon = new PagingDaemon(300);
    daemon.perPage = 100;
    const view = chat(daemon);
    await view.control.initial;
    expect(view.texts()).toEqual(messages(200, 300));

    // 250 new records: the forward read answers the newest 100; the gap before them takes two cut reads.
    daemon.count = 550;
    await view.control.refresh();
    view.control.stop();

    expect(view.texts()).toEqual(messages(200, 550));
  });
});
