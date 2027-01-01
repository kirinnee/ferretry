/**
 * ONE RELOAD GETS THE NEW RELEASE — in real Chromium, through the REAL built worker (`src/worker/service-worker.ts` →
 * `sw.verified.js`), over a site that is a signed release built and signed the way CI does (`support/browser/signed-release.ts`).
 *
 * The update path (docs/pwa-release-signing.md): a newer signed release is published over a running install, and the
 * reader reloads ONCE. Before this, that reload was answered from the installed release while the check ran behind it,
 * so only the SECOND reload showed the new app. Now a navigation finishes a BOUNDED check first
 * (`RELEASE_CHECK_DEADLINE_MS`), then answers from whatever release is installed — but only when no check was answered
 * recently (`RELEASE_RECENT_CHECK_MS`), so a slow phone does not pay the wait on every open:
 *   - N installed, N+1 published, a check due, one reload → N+1;
 *   - the site is down (offline start) → the installed release, at once;
 *   - the site answers the list slower than the deadline, a check due → the installed release within the deadline, and
 *     the check still lands behind it, so the next reload is N+1;
 *   - the same slow site, a check answered just now → the installed release at once, no wait at all;
 *   - N+1 signed by a key the worker does not trust, the site's worker unchanged → N stays at every reload, the refusal is reported,
 *     nothing is weakened. A deploy that brings a worker of its own is another case: docs/pwa-release-signing.md, "What this does and does not protect against".
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { releaseKey, sharedChromium, signedRelease, waitFor } from '../support/browser/index.ts';
import { RELEASE_CHECK_DEADLINE_MS } from '../../src/release/keeper.ts';

const WORKER = 'sw.verified.js';
const page = (name: string): string =>
  `<!doctype html><meta charset="utf-8"><title>${name}</title><p id="release">${name}</p>`;

let workDirectory = '';
let browser: Browser;
let trusted: Awaited<ReturnType<typeof releaseKey>>;
let stranger: Awaited<ReturnType<typeof releaseKey>>;
let counter = 0;
const next = (): number => {
  counter += 1;
  return counter;
};

/**
 * ONE SITE PER ROW: its own server, its own published release and its own knobs (down, slow list). The rows share nothing but the browser, so
 * they run side by side and the two that wait out a real deadline wait together, not one after the other.
 */
interface Site {
  /** What the site does right now: down (5xx), or slow to answer the signed list. */
  readonly knobs: { down: boolean; listDelayMs: number };
  readonly origin: () => string;
  /** Publishes one release over the site: the page says which release it is. */
  readonly publish: (name: string, sequence: number, key?: Awaited<ReturnType<typeof releaseKey>>) => Promise<void>;
  /** The same with a stranger's key, and the worker script the site served before: only the list and its files are the stranger's. */
  readonly publishByStranger: (name: string, sequence: number) => Promise<void>;
  readonly stop: () => Promise<void>;
}
const openSite = (): Site => {
  let files = new Map<string, Uint8Array>();
  const knobs = { down: false, listDelayMs: 0 };
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async request => {
      if (knobs.down) return new Response('down', { status: 503 });
      const { pathname } = new URL(request.url);
      const path = pathname === '/' ? 'index.html' : pathname.slice(1);
      if (path === 'release-manifest.json' && knobs.listDelayMs > 0) await Bun.sleep(knobs.listDelayMs);
      const bytes = files.get(path);
      if (bytes === undefined) return new Response('not found', { status: 404 });
      const type = path.endsWith('.html') ? 'text/html' : path.endsWith('.js') ? 'text/javascript' : 'text/plain';
      return new Response(bytes as Uint8Array<ArrayBuffer>, {
        headers: { 'content-type': type, 'cache-control': 'no-store' },
      });
    },
  });
  const publish: Site['publish'] = async (name, sequence, key = trusted) => {
    files = await signedRelease({
      directory: workDirectory,
      name: `${name}-${next()}`,
      files: new Map<string, string | Uint8Array>([['index.html', page(name)]]),
      identity: { commit: `a${String(sequence).padStart(6, '0')}`, sequence },
      key,
    });
  };
  return {
    knobs,
    origin: () => `http://127.0.0.1:${server.port}`,
    publish,
    publishByStranger: async (name, sequence) => {
      const worker = files.get(WORKER);
      if (worker === undefined) throw new Error('the site serves no worker yet');
      await publish(name, sequence, stranger);
      files.set(WORKER, worker);
    },
    stop: async () => await server.stop(true),
  };
};

beforeAll(async () => {
  workDirectory = await mkdtemp(join(tmpdir(), 'ferretry-release-reload-'));
  trusted = await releaseKey(workDirectory, 'trusted');
  stranger = await releaseKey(workDirectory, 'stranger');
  browser = await sharedChromium();
}, 240_000);

afterAll(async () => {
  if (workDirectory !== '') await rm(workDirectory, { recursive: true, force: true });
});

/** A fresh profile with the worker installed, controlling its page, and the site's release `name` on screen. */
const install = async (site: Site): Promise<{ context: BrowserContext; tab: Page }> => {
  const context = await browser.newContext();
  const tab = await context.newPage();
  await tab.goto(`${site.origin()}/`);
  await tab.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.verified.js', { scope: '/' });
    await navigator.serviceWorker.ready;
  });
  await tab.reload();
  await tab.waitForFunction(() => navigator.serviceWorker.controller !== null);
  return { context, tab };
};

/**
 * Lets the load's own check finish, then forgets that any check was answered — the state of a reader who last opened the
 * app a while ago, so the next load is the one that may wait. (The record is the origin's: a page may write it.)
 */
const makeCheckDue = async (tab: Page): Promise<void> => {
  await outcomeOfCheck(tab);
  await tab.evaluate(
    () =>
      new Promise<void>((done, fail) => {
        const open = indexedDB.open('fy-app', 1);
        open.onerror = () => fail(open.error);
        open.onsuccess = () => {
          const transaction = open.result.transaction('state', 'readwrite');
          const store = transaction.objectStore('state');
          const read = store.get('keeper');
          read.onsuccess = () => store.put({ ...(read.result as object), checkedAt: null }, 'keeper');
          transaction.oncomplete = () => done();
          transaction.onerror = () => fail(transaction.error);
        };
      }),
  );
};

/** Asks the worker for a check and waits for its answer (a check already running is shared). */
const outcomeOfCheck = async (tab: Page): Promise<unknown> =>
  await tab.evaluate(
    () =>
      new Promise(done => {
        const channel = new MessageChannel();
        channel.port1.onmessage = event => done((event.data as { outcome: unknown }).outcome);
        navigator.serviceWorker.controller?.postMessage({ type: 'fy-release-check' }, [channel.port2]);
      }),
  );

const shown = async (tab: Page): Promise<string | null> => await tab.textContent('#release');

/** The outcome the worker last recorded, as the page asks for it. */
const outcome = async (tab: Page): Promise<unknown> =>
  await tab.evaluate(
    () =>
      new Promise(done => {
        const channel = new MessageChannel();
        channel.port1.onmessage = event => done((event.data as { outcome: unknown }).outcome);
        navigator.serviceWorker.controller?.postMessage({ type: 'fy-release-status' }, [channel.port2]);
      }),
  );

const REFUSED = { status: 'refused', refusal: 'unknown-key', hadRelease: true };

/** Two more reloads, each with a check of its own: the installed release every time, and the refusal. */
const reloadsStayRefused = async (tab: Page): Promise<void> => {
  for (const reload of ['second', 'third']) {
    await tab.reload();
    expect([reload, await shown(tab)]).toEqual([reload, 'release-1']);
    expect([reload, await outcomeOfCheck(tab)]).toEqual([reload, REFUSED]);
  }
};

/** Asks the browser to look for a new worker now, and says whether it found one. */
const lookForWorker = async (tab: Page): Promise<{ installing: boolean; waiting: boolean }> =>
  await tab.evaluate(async () => {
    const registration = await (await navigator.serviceWorker.ready).update();
    return { installing: registration.installing !== null, waiting: registration.waiting !== null };
  });

const ROUNDS = 3;

/** When the worker last wrote down an answer of the site, in ms since the epoch: the end of that check. `null` after `makeCheckDue`. */
const checkOverAt = async (tab: Page): Promise<number | null> =>
  await tab.evaluate(
    () =>
      new Promise<number | null>((done, fail) => {
        const open = indexedDB.open('fy-app', 1);
        open.onerror = () => fail(open.error);
        open.onsuccess = () => {
          const read = open.result.transaction('state', 'readonly').objectStore('state').get('keeper');
          read.onerror = () => fail(read.error);
          read.onsuccess = () => done((read.result as { checkedAt: number | null }).checkedAt);
        };
      }),
  );

/**
 * A fresh site, a newer release on it, ONE reload. `null` = the reload showed the new release. Otherwise how long the load's check took,
 * counted from before the reload: the old release may be shown only when that is longer than the deadline, or the row is red here.
 */
const reloadOnce = async (): Promise<number | null> => {
  const site = openSite();
  await site.publish('release-1', 1);
  const { context, tab } = await install(site);
  try {
    expect(await shown(tab)).toBe('release-1');
    await makeCheckDue(tab);
    await site.publish('release-2', 2);
    const reloadedAt = Date.now();
    await tab.reload();
    const release = await shown(tab);
    if (release === 'release-2') return null;
    expect(release).toBe('release-1');
    // This load's own check is known by its time: the word 'updated' may be left from the first install.
    let overAt: number | null = null;
    await waitFor(
      async () => {
        overAt = await checkOverAt(tab);
        return overAt !== null && overAt >= reloadedAt;
      },
      'the check behind the load to land',
      { within: 30_000 },
    );
    expect(await outcome(tab)).toMatchObject({ status: 'updated' });
    const took = Number(overAt) - reloadedAt;
    expect(took, 'the old release was shown although its check was over in time').toBeGreaterThan(
      RELEASE_CHECK_DEADLINE_MS,
    );
    return took;
  } finally {
    await context.close();
    await site.stop();
  }
};

describe('a reload after a newer signed release was published', () => {
  test.concurrent('one reload shows the new release, not two', async () => {
    // A load waits for its check no longer than the deadline, and on a full computer a check may take longer than that. Such a round
    // says nothing about one reload: it begins again with a fresh site. Only a round that showed the new release ends the row green.
    const late: number[] = [];
    while (late.length < ROUNDS) {
      const took = await reloadOnce();
      if (took === null) return;
      late.push(took);
    }
    throw new Error(`no check of ${ROUNDS} was over within ${RELEASE_CHECK_DEADLINE_MS} ms: ${late.join(', ')} ms`);
  }, 180_000);

  test.concurrent('the site being down starts the installed release', async () => {
    const site = openSite();
    await site.publish('release-1', 1);
    const { context, tab } = await install(site);
    try {
      site.knobs.down = true;
      await tab.reload();
      expect(await shown(tab)).toBe('release-1');
    } finally {
      await context.close();
      await site.stop();
    }
  }, 60_000);

  test.concurrent('a list slower than the deadline is waited for no longer than the deadline, and lands behind the reload', async () => {
    const site = openSite();
    await site.publish('release-1', 1);
    const { context, tab } = await install(site);
    try {
      await makeCheckDue(tab);
      await site.publish('release-2', 2);
      site.knobs.listDelayMs = RELEASE_CHECK_DEADLINE_MS + 2_000;
      await tab.reload();
      expect(await shown(tab)).toBe('release-1');
      // The check was not abandoned: it finishes behind the reload, and the next one is the new release.
      await waitFor(
        async () => ((await outcome(tab)) as { status?: string } | null)?.status === 'updated',
        'the late check to land',
        {
          within: 30_000,
        },
      );
      site.knobs.listDelayMs = 0;
      await tab.reload();
      expect(await shown(tab)).toBe('release-2');
    } finally {
      await context.close();
      await site.stop();
    }
  }, 90_000);

  test.concurrent('a slow site, with a check answered recently, still shows the installed release and lands behind the load', async () => {
    const site = openSite();
    await site.publish('release-1', 1);
    const { context, tab } = await install(site);
    try {
      await outcomeOfCheck(tab);
      await site.publish('release-2', 2);
      site.knobs.listDelayMs = RELEASE_CHECK_DEADLINE_MS + 2_000;
      await tab.reload();
      expect(await shown(tab)).toBe('release-1');
      // How long it took is `tests/realworld/release-reload.test.ts`. The check still runs behind the load, so the reload after it is the new release.
      await waitFor(
        async () => ((await outcome(tab)) as { status?: string } | null)?.status === 'updated',
        'the late check to land',
        { within: 30_000 },
      );
      site.knobs.listDelayMs = 0;
      await tab.reload();
      expect(await shown(tab)).toBe('release-2');
    } finally {
      await context.close();
      await site.stop();
    }
  }, 90_000);

  test.concurrent('a release signed by a key the worker does not trust is refused at once and never shown, not after the browser looked for a worker either', async () => {
    const site = openSite();
    await site.publish('release-1', 1);
    const { context, tab } = await install(site);
    try {
      await makeCheckDue(tab);
      await site.publishByStranger('release-evil', 2);
      await tab.reload();
      expect(await shown(tab)).toBe('release-1');
      expect(await outcome(tab)).toEqual(REFUSED);
      // The browser looks for a new worker on its own schedule; here it is asked to, and finds the one it has.
      expect(await lookForWorker(tab)).toEqual({ installing: false, waiting: false });
      await reloadsStayRefused(tab);
    } finally {
      await context.close();
      await site.stop();
    }
  }, 60_000);

  test.concurrent('the same release, its list slower than the deadline, is refused behind the reload and never shown', async () => {
    const site = openSite();
    await site.publish('release-1', 1);
    const { context, tab } = await install(site);
    try {
      await makeCheckDue(tab);
      await site.publishByStranger('release-evil', 2);
      site.knobs.listDelayMs = RELEASE_CHECK_DEADLINE_MS + 2_000;
      await tab.reload();
      expect(await shown(tab)).toBe('release-1');
      // Nothing was refused before, so this is the late check's own answer.
      await waitFor(
        async () => ((await outcome(tab)) as { status?: string } | null)?.status === 'refused',
        'the late check to refuse',
        { within: 30_000 },
      );
      site.knobs.listDelayMs = 0;
      await reloadsStayRefused(tab);
    } finally {
      await context.close();
      await site.stop();
    }
  }, 90_000);
});
