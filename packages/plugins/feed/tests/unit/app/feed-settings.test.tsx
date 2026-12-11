import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { FeedViewSchema, type FeedView } from '../../../contract/index.ts';
import { FeedPanel as Panel } from '../../../app/views/feed-settings.tsx';
import { ageWords, feedBadge, problemSentence, refreshAll } from '../../../app/lib/refresh.ts';

const NOW = Date.parse('2026-12-11T12:00:00.000Z');
const fresh = (over: Record<string, unknown> = {}): FeedView =>
  FeedViewSchema.parse({
    status: {
      state: 'fresh',
      sequence: 9,
      issuedAt: '2026-12-11T11:00:00.000Z',
      expires: '2026-12-18T11:00:00.000Z',
      readAt: '2026-12-11T11:30:00.000Z',
      modelCount: 412,
      last: { at: '2026-12-11T11:30:00.000Z', outcome: 'unchanged', sentence: 'model feed is up to date (sequence 9)' },
      sentence: 'model feed from 1 h ago, 412 model ids',
      ...over,
    },
    models: { anthropic: ['claude-fable-5-2'] },
  });
const html = (view: FeedView, busy = false, note: string | null = null) =>
  renderToStaticMarkup(<Panel view={view} busy={busy} note={note} nowMs={NOW} onRefresh={() => {}} />);

describe('Settings › Updates & models', () => {
  test('says the last read, its age, the count and the daemon sentence, with a Refresh button', () => {
    const markup = html(fresh());
    expect(markup).toContain('Following');
    expect(markup).toContain('30 min ago');
    expect(markup).toContain('412');
    expect(markup).toContain('model feed from 1 h ago, 412 model ids');
    expect(markup).toContain('Refresh');
    expect(markup).not.toContain('Last read refused');
  });

  test('a refused read says why, in the daemon words', () => {
    const view = fresh({
      last: {
        at: '2026-12-11T11:59:00.000Z',
        outcome: 'refused',
        sentence: 'model feed unverified: it expired on 2026-12-10; kept the list from 1 h ago',
      },
    });
    const markup = html(view);
    expect(markup).toContain('Last read refused');
    expect(markup).toContain('model feed unverified: it expired on 2026-12-10');
  });

  test('a build with no key says so, and nothing is held', () => {
    const view = FeedViewSchema.parse({
      status: {
        state: 'none',
        modelCount: 0,
        last: {
          at: '2026-12-11T11:59:00.000Z',
          outcome: 'not-set-up',
          sentence: 'model feed not set up on this build: no key compiled in; the curated model lists stay in effect',
        },
        sentence:
          'no model feed held yet; model feed not set up on this build: no key compiled in; the curated model lists stay in effect',
      },
      models: {},
    });
    const markup = html(view);
    expect(markup).toContain('Not set up');
    expect(markup).toContain('Not read yet');
    expect(feedBadge(view)).toEqual({ tone: 'pend', text: 'Not set up' });
  });

  test('busy disables the button and a note is shown', () => {
    const markup = html(fresh(), true, 'Refresh did not work.');
    expect(markup).toContain('Refreshing…');
    expect(markup).toContain('disabled');
    expect(markup).toContain('Refresh did not work.');
  });

  test('ages and badges', () => {
    expect(ageWords(NOW, NOW)).toBe('just now');
    expect(ageWords(NOW - 5 * 60_000, NOW)).toBe('5 min ago');
    expect(ageWords(NOW - 3 * 3_600_000, NOW)).toBe('3 h ago');
    expect(ageWords(NOW - 72 * 3_600_000, NOW)).toBe('3 days ago');
    expect(feedBadge(fresh({ state: 'stale' }))).toEqual({ tone: 'warn', text: 'Old' });
    expect(problemSentence(fresh())).toBeUndefined();
    expect(feedBadge(fresh({ state: 'none', last: undefined }))).toEqual({ tone: 'pend', text: 'Nothing held' });
  });
});

describe('Refresh', () => {
  const calls: string[] = [];
  const client = (configurable: boolean) => ({
    call: async (route: string, options?: { params?: Record<string, string> }) => {
      calls.push(options?.params === undefined ? route : `${route} ${options.params.loginId}`);
      if (route === 'POST /v1/feed/refresh') return fresh();
      if (route === 'GET /v1/logins') return { logins: [{ id: 'claude' }, { id: 'zai' }] };
      if (route.includes('force') && options?.params?.loginId === 'zai') throw new Error('cooling');
      void configurable;
      return {};
    },
  });

  test('reads the feed and the catalog for anyone; the keyed lists only where the caller may configure', async () => {
    calls.length = 0;
    const plain = await refreshAll(client(false) as never, false);
    expect(plain.keyedRead).toBe(0);
    expect(calls).toEqual(['POST /v1/feed/refresh', 'POST /v1/models/refresh']);
    calls.length = 0;
    const owner = await refreshAll(client(true) as never, true);
    expect(calls).toEqual([
      'POST /v1/feed/refresh',
      'POST /v1/models/refresh',
      'GET /v1/logins',
      'POST /v1/logins/:loginId/model-list/force claude',
      'POST /v1/logins/:loginId/model-list/force zai',
    ]);
    // One login that cannot be read again leaves the Refresh whole.
    expect(owner.keyedRead).toBe(1);
    expect(owner.view.status.modelCount).toBe(412);
  });
});

describe('Refresh, when a read beside the feed fails', () => {
  const failing = (broken: string) => ({
    call: async (route: string) => {
      if (route === broken) throw new Error(`${route} down`);
      if (route === 'POST /v1/feed/refresh') return fresh();
      if (route === 'GET /v1/logins') return { logins: [{ id: 'claude' }] };
      return {};
    },
  });

  test('the published-catalog check failing leaves the feed answer whole', async () => {
    const done = await refreshAll(failing('POST /v1/models/refresh') as never, true);
    expect(done.view.status.modelCount).toBe(412);
    expect(done.keyedRead).toBe(1);
  });

  test('an unreadable logins list means nothing keyed to read, not a failed Refresh', async () => {
    const done = await refreshAll(failing('GET /v1/logins') as never, true);
    expect(done.keyedRead).toBe(0);
    expect(done.view.status.modelCount).toBe(412);
  });

  test('a feed that cannot be refreshed is the Refresh failing', async () => {
    await expect(refreshAll(failing('POST /v1/feed/refresh') as never, true)).rejects.toThrow('down');
  });
});
