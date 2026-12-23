import { describe, expect, test } from 'bun:test';
import type { ReleaseRequestMessage } from '../../../src/release/keeper.ts';
import {
  type AppSite,
  type AskWorker,
  appSite,
  LOOK_EVERY_MS,
  MOST_OWN_RELOADS,
  type SiteApp,
  watchForNewerApp,
} from '../../../src/shell/newer-app.ts';

const HASH = 'A'.repeat(43);
const list = (commit: string, files: readonly string[]): string =>
  JSON.stringify({
    version: '5.0.0',
    sequence: 7,
    commit,
    worker: 'sw.verified.js',
    createdAt: '2026-12-23T00:00:00Z',
    files: Object.fromEntries(['sw.verified.js', ...files].map(file => [file, HASH])),
  });

const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const here = (): AbortSignal => new AbortController().signal;
/** Its answer comes a turn later, like a real worker's. */
const workerSaying =
  (status: unknown, heard: ReleaseRequestMessage[] = []): AskWorker =>
  (message, port) => {
    heard.push(message);
    setTimeout(() => {
      port.postMessage({ type: 'fy-release-outcome', outcome: status });
      port.close();
    }, 0);
  };

function site(
  answer: (signal: AbortSignal) => Response | Promise<Response>,
  options: { readonly script?: string | undefined; readonly storage?: 'refused'; readonly worker?: AskWorker } = {},
) {
  const kept = new Map<string, string>();
  const asked: unknown[] = [];
  let reloads = 0;
  const made = appSite({
    fetch: async (url, init) => {
      asked.push([url, init.cache, init.credentials, init.redirect]);
      return await answer(init.signal);
    },
    script: () => ('script' in options ? options.script : '/assets/index-old.js'),
    worker: async () => options.worker,
    storage: () => {
      if (options.storage === 'refused') throw new Error('SecurityError');
      return { getItem: key => kept.get(key) ?? null, setItem: (key, value) => void kept.set(key, value) };
    },
    reload: () => {
      reloads += 1;
    },
  });
  return { made, asked, reloads: () => reloads };
}

describe('which app this site has', () => {
  test('the list names the script this page runs: the same app, asked past every cache, without credentials or redirects', async () => {
    const { made, asked } = site(() => new Response(list(OLD, ['index.html', 'assets/index-old.js'])));
    expect(await made.look(here())).toEqual({ kind: 'same' });
    expect(asked).toEqual([['/release-manifest.json', 'no-store', 'omit', 'error']]);
  });

  test('another app, and no worker: a reload reads the site, so it is ready', async () => {
    const { made } = site(() => new Response(list(NEW, ['index.html', 'assets/index-new.js'])));
    expect(await made.look(here())).toEqual({ kind: 'other', commit: NEW, ready: true });
  });

  test('another app is ready only when the worker has verified and installed what the site has', async () => {
    const heard: ReleaseRequestMessage[] = [];
    for (const [outcome, ready] of [
      [{ status: 'updated' }, true],
      [{ status: 'current' }, true],
      [{ status: 'unreachable' }, false],
      [{ status: 'unverified' }, false],
      [{ status: 'refused', refusal: 'hash-mismatch', hadRelease: true }, false],
      [null, false],
      ['nonsense', false],
    ] as const) {
      const { made } = site(() => new Response(list(NEW, ['index.html'])), { worker: workerSaying(outcome, heard) });
      expect([outcome, await made.look(here())]).toEqual([outcome, { kind: 'other', commit: NEW, ready }]);
    }
    expect(new Set(heard.map(message => message.type))).toEqual(new Set(['fy-release-check']));
  });

  test('a page instead of a list, an error, a list without end, no connection and no script of ours say nothing', async () => {
    const endless = new ReadableStream<Uint8Array>({
      pull: controller => controller.enqueue(new Uint8Array(512 * 1024)),
    });
    for (const { made } of [
      site(() => new Response('<!doctype html>')),
      site(() => new Response(list(NEW, ['index.html']), { status: 500 })),
      site(() => new Response(endless)),
      site(() => Promise.reject(new Error('offline'))),
      site(() => new Response(list(NEW, ['index.html'])), { script: undefined }),
    ])
      expect(await made.look(here())).toEqual({ kind: 'unknown' });
  });

  test('leaving the page ends a request that never answers, and a worker that never answers', async () => {
    let ended = false;
    const silent = site(
      signal =>
        new Promise(() => {
          signal.addEventListener('abort', () => {
            ended = true;
          });
        }),
    );
    const left = new AbortController();
    const looked = silent.made.look(left.signal);
    await Promise.resolve();
    left.abort();
    expect(await looked).toEqual({ kind: 'unknown' });
    expect(ended).toBe(true);

    const asked = Promise.withResolvers<void>();
    const mute = site(() => new Response(list(NEW, ['index.html'])), { worker: () => asked.resolve() });
    const leaving = new AbortController();
    const waiting = mute.made.look(leaving.signal);
    await asked.promise;
    leaving.abort();
    expect(await waiting).toEqual({ kind: 'other', commit: NEW, ready: false });
  });

  test('it reloads once for one release, also when two take turns, and never without end', () => {
    const { made, reloads } = site(() => new Response(''));
    expect([OLD, NEW, OLD, NEW].map(commit => made.reloadFor(commit))).toEqual([true, true, false, false]);
    for (let i = 0; i < 20; i += 1) made.reloadFor(String(i).padStart(40, '0'));
    expect(reloads()).toBe(MOST_OWN_RELOADS);
  });

  test('it never reloads by itself where it could not remember that', () => {
    const refused = site(() => new Response(''), { storage: 'refused' });
    expect(refused.made.reloadFor(NEW)).toBe(false);
    expect(refused.reloads()).toBe(0);
  });
});

const SAME: SiteApp = { kind: 'same' };
const UNKNOWN: SiteApp = { kind: 'unknown' };
const other = (ready: boolean): SiteApp => ({ kind: 'other', commit: NEW, ready });

function watched(answers: (SiteApp | Promise<SiteApp>)[], reloadWorks = true) {
  const told: string[] = [];
  const reloadedFor: string[] = [];
  const timers: { run: () => void; ms: number }[] = [];
  let looks = 0;
  const fake: AppSite = {
    look: async () => {
      looks += 1;
      return (await answers.shift()) ?? UNKNOWN;
    },
    reloadFor: commit => {
      reloadedFor.push(commit);
      return reloadWorks;
    },
  };
  const watch = watchForNewerApp(fake, known => void told.push(known), {
    set: (run, ms) => timers.push({ run, ms }),
    clear: () => undefined,
  });
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  };
  /** The newest timer rings. */
  const later = async (): Promise<void> => {
    expect(timers.at(-1)?.ms).toBe(LOOK_EVERY_MS);
    timers.at(-1)?.run();
    await settle();
  };
  return { told, reloadedFor, timers, watch, settle, later, looks: () => looks };
}

describe('waiting for the new app', () => {
  test('it says the app is not here, looks again, and reloads once a reload is sure to bring another', async () => {
    const w = watched([SAME, other(false), other(true)]);
    await w.settle();
    expect(w.told).toEqual(['not-yet']);
    await w.later();
    // The site has it, the worker has not installed it: a reload now would bring the old app, so none is made.
    expect([w.told, w.reloadedFor]).toEqual([['not-yet', 'unknown'], []]);
    await w.later();
    expect(w.reloadedFor).toEqual([NEW]);
    expect(w.timers).toHaveLength(2); // The page is leaving: no further look.
  });

  test('one look without an answer keeps the word, a second in a row takes it back, and it goes on looking', async () => {
    const w = watched([SAME, UNKNOWN, UNKNOWN, SAME]);
    await w.settle();
    await w.later();
    expect(w.told).toEqual(['not-yet']);
    await w.later();
    expect(w.told).toEqual(['not-yet', 'unknown']);
    await w.later();
    expect(w.told).toEqual(['not-yet', 'unknown', 'not-yet']);
  });

  test('a press looks at once and says so, and never starts a second look beside a running one', async () => {
    const slow = Promise.withResolvers<SiteApp>();
    const w = watched([SAME, slow.promise]);
    await w.settle();
    w.watch.lookNow();
    w.watch.lookNow();
    await w.settle();
    expect(w.looks()).toBe(2);
    slow.resolve(SAME);
    await w.settle();
    expect(w.told).toEqual(['not-yet', 'still-not-yet']);
    expect(w.reloadedFor).toEqual([]);
  });

  test('another app that a reload already tried: no claim, and still looking', async () => {
    const w = watched([other(true)], false);
    await w.settle();
    expect(w.told).toEqual(['unknown']);
    expect(w.timers).toHaveLength(1);
  });

  test('a page that was left neither speaks, reloads nor looks again', async () => {
    const w = watched([other(true)]);
    w.watch.stop();
    await w.settle();
    w.watch.lookNow();
    await w.settle();
    expect([w.told, w.reloadedFor, w.timers, w.looks()]).toEqual([[], [], [], 1]);
  });
});
