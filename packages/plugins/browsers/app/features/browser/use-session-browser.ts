/**
 * THIS SESSION'S BROWSER PAGES, as the daemon lists them — for the browser surface list, for proving
 * `%browser:` references, and for bringing a page's tab into the person's view.
 *
 * One read of `GET /v1/ferrets/:ferretId/browser` through the daemon's client, again on every
 * `browsers.page-changed` event of the session — or every {@link PAGE_POLL_MS} while there is no live feed and every
 * {@link PAGE_LIVE_POLL_MS} as the safety net while there is, and never while the tab is hidden
 * (`startFeedAwarePoll`, today's feed-aware poll). The status lists every page that belongs to the session — the agent's and the person's, popups included — and nothing
 * of any other session's.
 *
 * NULL IS "NOT READ". A device without the `browser` grant, a daemon that cannot answer, or a page that
 * has not asked yet all read as null, and a reader of null proves nothing and lists nothing. An answer
 * for another session is a crossed response and is dropped rather than shown.
 *
 * The returned status keeps its identity while the pages a reader sees are unchanged, so a consumer
 * memoised on it — the transcript's reference surface above all — does not rebuild on every poll.
 */

import { type FeedAwarePollEnvironment, startFeedAwarePoll } from '@ferretry/app';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PAGE_LIVE_POLL_MS, PAGE_POLL_MS, pageChangeFeed } from '../../lib/page-feed.ts';
import { fetchRemoteBrowserStatus, runRemoteBrowserAction } from '../../lib/remote-browser.ts';
import type { BrowserDaemon, BrowserSessionScope } from '../../lib/scope.ts';
import { eventsHeard } from '../../lib/unseen-pages.ts';
import type { BrowserAction, BrowserPageSummary, BrowserStatus } from '../../../contract/wire/browser.ts';

export interface SessionBrowserDependencies {
  /** The cadence while no live feed says what changed. */
  readonly pollMs?: number;
  /** The safety-net cadence while the feed is live. */
  readonly livePollMs?: number;
  /** The poll's timers and the tab's visibility; the browser's when absent. */
  readonly pollEnvironment?: FeedAwarePollEnvironment;
}

export interface SessionBrowser {
  /** The session's browser status, or null until one has been read. */
  readonly status: BrowserStatus | null;
  /** Points the person's view at this page — what opening its tab means. */
  readonly activatePage: (pageId: string) => void;
  /**
   * One person's toolbar action on the session's browser — a new page, a closed one. Answers the status
   * the daemon reports after it, or null when it was refused; a refusal is followed by a fresh read.
   */
  readonly act: (action: BrowserAction) => Promise<BrowserStatus | null>;
  /**
   * Pages that closed WITHOUT this reader asking (the agent, another device, the page itself): each stays listed as ended,
   * with what it last was, until the person clears it. A page this reader closed never comes back here.
   */
  readonly ended: readonly BrowserPageSummary[];
  /** Forgets one ended page (one tap). */
  readonly clearEnded: (pageId: string) => void;
  /**
   * How many `opened` events the app had heard for this ferret when the read behind `status` STARTED (`unseen-pages.ts`): an
   * event after it is not settled by this list.
   */
  readonly askedAt: number;
}

/** Every fact about a page that a list row or a proof reads — and nothing that merely ticks. */
const pageIdentity = (page: BrowserPageSummary): string =>
  [
    page.id,
    page.name ?? '',
    page.title,
    page.url,
    page.incognito === true ? 'i' : '',
    page.identity ?? '',
    page.ownerSessionId ?? '',
    page.ownerName ?? '',
    // The tab icon and the reason it is missing arrive after the first status (the worker looks in the background), and a
    // check the page shows turns its tab to "needs you": both are what a reader sees.
    page.favicon ?? '',
    page.faviconWhy ?? '',
    page.challenge?.provider ?? '',
  ].join('\u0002');

/** The status's identity: its session, its state, the page in view and every page's own facts. */
export const sessionBrowserIdentity = (status: BrowserStatus | null): string =>
  status === null
    ? 'unread'
    : [
        status.sessionId,
        status.state,
        'activePageId' in status ? status.activePageId : '',
        ...status.pages.map(pageIdentity),
      ].join('\u0001');

/**
 * The page a key names in this status — its human name, or the browser's page id — or undefined when
 * the session holds no such page.
 */
export const browserPageForKey = (status: BrowserStatus | null, key: string): BrowserPageSummary | undefined =>
  status?.pages.find(page => page.id === key || page.name === key);

export function useSessionBrowser(
  scope: BrowserSessionScope,
  daemon: BrowserDaemon,
  dependencies?: SessionBrowserDependencies,
): SessionBrowser {
  const [status, setStatus] = useState<BrowserStatus | null>(null);
  const pollMs = dependencies?.pollMs ?? PAGE_POLL_MS;
  const livePollMs = dependencies?.livePollMs ?? PAGE_LIVE_POLL_MS;
  const pollEnvironment = dependencies?.pollEnvironment;
  const epoch = useRef(0);
  const [askedAt, setAskedAt] = useState(0);
  const [ended, setEnded] = useState<readonly BrowserPageSummary[]>([]);
  // The pages the last answer listed, and the ones this reader is closing (their disappearance is the close it asked for).
  const seen = useRef<ReadonlyMap<string, BrowserPageSummary>>(new Map());
  // Ids this reader closed, kept for the life of the scope: a stale answer that still lists one must never turn the close into an
  // "Ended" ghost. An id leaves only when its close was refused AND a fresh read still lists the page.
  const closing = useRef<ReadonlySet<string>>(new Set());
  const refused = useRef<ReadonlySet<string>>(new Set());
  // A request clock: an answer that was asked for before the latest action reply is older than that reply, and is dropped.
  const clock = useRef(0);
  const lastReply = useRef(0);

  /** Reads an answer: a page that was listed and is gone, and that this reader did not close, ended elsewhere. */
  const observe = useCallback((next: BrowserStatus): void => {
    const now = new Map(next.pages.map(item => [item.id, item]));
    const gone = [...seen.current.values()].filter(item => !now.has(item.id) && !closing.current.has(item.id));
    seen.current = now;
    const reinstated = [...refused.current].filter(id => now.has(id));
    if (reinstated.length > 0) {
      closing.current = new Set([...closing.current].filter(id => !reinstated.includes(id)));
      refused.current = new Set([...refused.current].filter(id => !reinstated.includes(id)));
    }
    setEnded(current => {
      const kept = current.filter(item => !now.has(item.id));
      const added = gone.filter(item => !kept.some(other => other.id === item.id));
      return added.length === 0 && kept.length === current.length ? current : [...kept, ...added];
    });
  }, []);
  const clearEnded = useCallback((pageId: string): void => {
    setEnded(current => current.filter(item => item.id !== pageId));
  }, []);

  const read = useCallback(
    (mine: number): Promise<void> => {
      clock.current += 1;
      const started = clock.current;
      const asked = eventsHeard(daemon.daemonId, scope.sessionId);
      // Returned, so the feed-aware poll skips a tick while this read is parked (behind a locked machine's unlock).
      return fetchRemoteBrowserStatus(daemon, scope)
        .then(next => {
          if (epoch.current !== mine || started < lastReply.current) return;
          setAskedAt(asked);
          setStatus(next);
          if (next !== null) observe(next);
        })
        .catch(() => {
          // Unread proves nothing: the list says it cannot see the pages, and no reference is proved.
        });
    },
    [daemon, scope, observe],
  );

  useEffect(() => {
    epoch.current += 1;
    const mine = epoch.current;
    setStatus(null);
    setEnded([]);
    seen.current = new Map();
    closing.current = new Set();
    refused.current = new Set();
    return startFeedAwarePoll({
      read: () => read(mine),
      everyMs: pollMs,
      liveEveryMs: livePollMs,
      relevant: () => true,
      feed: pageChangeFeed(daemon.client, scope.sessionId),
      ...(pollEnvironment === undefined ? {} : { environment: pollEnvironment }),
    });
  }, [read, daemon, scope.sessionId, pollMs, livePollMs, pollEnvironment]);

  const act = useCallback(
    async (action: BrowserAction): Promise<BrowserStatus | null> => {
      const mine = epoch.current;
      const closed = action.action === 'close-page' ? action.pageId : undefined;
      const asked = eventsHeard(daemon.daemonId, scope.sessionId);
      if (closed !== undefined) closing.current = new Set(closing.current).add(closed);
      try {
        const result = await runRemoteBrowserAction(daemon, scope, action);
        if (epoch.current !== mine) return null;
        clock.current += 1;
        lastReply.current = clock.current;
        setAskedAt(asked);
        setStatus(result.status);
        observe(result.status);
        return result.status;
      } catch {
        // The page closed under the click, or the daemon refused: the next read says which.
        // Still closing until a fresh read lists the page: a reply lost after the daemon closed it must not leave a ghost.
        if (closed !== undefined) refused.current = new Set(refused.current).add(closed);
        void read(mine);
        return null;
      }
    },
    [daemon, scope, read, observe],
  );
  const activatePage = useCallback(
    (pageId: string): void => {
      void act({ action: 'activate-page', pageId });
    },
    [act],
  );

  const identity = sessionBrowserIdentity(status);
  // biome-ignore lint/correctness/useExhaustiveDependencies: identity is the stable key for status
  const stable = useMemo(() => status, [identity]);
  return useMemo(
    () => ({ status: stable, activatePage, act, ended, clearEnded, askedAt }),
    [stable, activatePage, act, ended, clearEnded, askedAt],
  );
}
