import { describe, expect, test } from 'bun:test';
import type { ReleaseRequestMessage } from '../../../src/release/keeper.ts';
import {
  type AppSite,
  type AskWorker,
  appSite,
  LOOK_EVERY_MS,
  MOST_OWN_RELOADS,
  NEWEST_WAIT_MS,
  reloadForNewest,
  type SiteApp,
  watchForNewerApp,
} from '../../../src/shell/newer-app.ts';

const OLD = '/assets/app-old.js';
const NEW = '/assets/app-new.js';
const page = (script: string): string =>
  `<!doctype html><script src="/arrival.js"></script><script type="module" crossorigin src="${script}"></script>`;
const here = (): AbortSignal => new AbortController().signal;
/** Its answer comes a turn later, like a real worker's. */
const workerSaying =
  (answer: unknown, heard: ReleaseRequestMessage[] = []): AskWorker =>
  (message, port) => {
    heard.push(message);
    setTimeout(() => {
      port.postMessage(answer);
      port.close();
    }, 0);
  };

function site(
  answer: (signal: AbortSignal) => Response | Promise<Response>,
  options: {
    readonly script?: string | undefined;
    readonly storage?: 'refused';
    readonly worker?: () => Promise<{ readonly ask: AskWorker; readonly answersUs: boolean } | undefined>;
  } = {},
) {
  const kept = new Map<string, string>();
  const asked: unknown[] = [];
  let reloads = 0;
  const made = appSite({
    fetch: async (url, init) => {
      asked.push([url, init.cache, init.credentials, init.redirect]);
      return await answer(init.signal);
    },
    script: () => ('script' in options ? options.script : OLD),
    worker: options.worker ?? (async () => undefined),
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

describe('which app a reload brings', () => {
  test('the app page names the script this page runs: the same app, asked past every cache, without credentials or redirects', async () => {
    const { made, asked } = site(() => new Response(page(OLD)));
    expect(await made.look(here())).toEqual({ kind: 'same' });
    expect(asked).toEqual([['/app/', 'no-store', 'omit', 'error']]);
  });

  test('it names another script: another app', async () => {
    expect(await site(() => new Response(page(NEW))).made.look(here())).toEqual({ kind: 'other', script: NEW });
  });

  test('the page is read only after the worker has checked, so what it serves by then is the answer', async () => {
    const heard: ReleaseRequestMessage[] = [];
    let serves = OLD;
    const { made } = site(() => new Response(page(serves)), {
      worker: async () => ({
        answersUs: true,
        ask: (message, port) => {
          setTimeout(() => {
            serves = NEW; // Installed just before it answers.
            workerSaying({ type: 'fy-release-outcome', outcome: { status: 'updated' } }, heard)(message, port);
          }, 0);
        },
      }),
    });
    expect(await made.look(here())).toEqual({ kind: 'other', script: NEW });
    expect(heard).toEqual([{ type: 'fy-release-check' }]);
  });

  test('whatever the worker says, a release it does not serve is not claimed: an old check, a refusal, an error', async () => {
    for (const said of [
      { type: 'fy-release-outcome', outcome: { status: 'current' } },
      { type: 'fy-release-outcome', outcome: { status: 'refused', refusal: 'hash-mismatch', hadRelease: true } },
      null,
    ]) {
      const { made } = site(() => new Response(page(OLD)), {
        worker: async () => ({ answersUs: true, ask: workerSaying(said) }),
      });
      expect(await made.look(here())).toEqual({ kind: 'same' });
    }
  });

  test('a page loaded past its worker reads the site, not what its next load gets: it says nothing', async () => {
    const { made, asked } = site(() => new Response(page(NEW)), {
      worker: async () => ({ answersUs: false, ask: workerSaying(null) }),
    });
    expect(await made.look(here())).toEqual({ kind: 'unknown' });
    expect(asked).toEqual([]);
  });

  test('another page, an error, a page without end, no connection and no script of ours say nothing', async () => {
    const endless = new ReadableStream<Uint8Array>({
      pull: controller => controller.enqueue(new Uint8Array(512 * 1024)),
    });
    for (const { made } of [
      site(() => new Response('<!doctype html><script src="/arrival.js"></script>')),
      site(() => new Response(page('https://elsewhere.test/app.js'))),
      site(() => new Response(page('//elsewhere.test/app.js'))),
      site(() => new Response(page(NEW), { status: 503 })),
      site(() => new Response(endless)),
      site(() => Promise.reject(new Error('offline'))),
      site(() => new Response(page(NEW)), { script: undefined }),
      site(() => new Response(page(NEW)), { worker: () => Promise.reject(new Error('SecurityError')) }),
    ])
      expect(await made.look(here())).toEqual({ kind: 'unknown' });
  });

  test('leaving the page ends a request that never answers', async () => {
    const started = Promise.withResolvers<void>();
    let ended = false;
    const { made } = site(
      signal =>
        new Promise(() => {
          signal.addEventListener('abort', () => {
            ended = true;
          });
          started.resolve();
        }),
    );
    const left = new AbortController();
    const looked = made.look(left.signal);
    await started.promise;
    left.abort();
    expect(await looked).toEqual({ kind: 'unknown' });
    expect(ended).toBe(true);
  });

  test('leaving the page while its worker is looked up asks that worker nothing, and reads no page', async () => {
    const lookup = Promise.withResolvers<{ readonly ask: AskWorker; readonly answersUs: boolean }>();
    const heard: ReleaseRequestMessage[] = [];
    const { made, asked } = site(() => new Response(page(NEW)), { worker: () => lookup.promise });
    const left = new AbortController();
    const looked = made.look(left.signal);
    left.abort();
    lookup.resolve({ answersUs: true, ask: workerSaying(null, heard) });
    expect(await looked).toEqual({ kind: 'unknown' });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect([heard, asked]).toEqual([[], []]);
  });

  test('it reloads once for one app, also when two take turns, and never without end', () => {
    const { made, reloads } = site(() => new Response(''));
    expect([OLD, NEW, OLD, NEW].map(script => made.reloadFor(script))).toEqual([true, true, false, false]);
    for (let i = 0; i < 20; i += 1) made.reloadFor(`/assets/app-${i}.js`);
    expect(reloads()).toBe(MOST_OWN_RELOADS);
  });

  test('it never reloads by itself where it could not remember that', () => {
    const refused = site(() => new Response(''), { storage: 'refused' });
    expect(refused.made.reloadFor(NEW)).toBe(false);
    expect(refused.reloads()).toBe(0);
  });
});

describe('the press on Reload for the new app', () => {
  /** What happened, in its order. */
  function pressed(worker: (did: string[]) => ReturnType<Parameters<typeof appSite>[0]['worker']>, ms?: number) {
    const did: string[] = [];
    return {
      did,
      done: reloadForNewest({ worker: () => worker(did), reload: () => void did.push('loaded') }, ms),
    };
  }

  test('the worker looks and installs first, then the page is loaded, once; also a worker this page was loaded past', async () => {
    for (const answersUs of [true, false]) {
      const { did, done } = pressed(async told => ({
        answersUs,
        ask: (message, port) => {
          told.push(message.type);
          setTimeout(() => {
            told.push('installed');
            workerSaying({ type: 'fy-release-outcome', outcome: { status: 'updated' } })(message, port);
          }, 0);
        },
      }));
      await done;
      expect(did).toEqual(['fy-release-check', 'installed', 'loaded']);
    }
  });

  test('no worker, a worker that cannot be looked up and one that throws: the page is loaded all the same', async () => {
    for (const worker of [
      async () => undefined,
      () => Promise.reject(new Error('SecurityError')),
      async () => ({
        answersUs: true,
        ask: () => {
          throw new Error('InvalidStateError');
        },
      }),
    ]) {
      const { did, done } = pressed(worker);
      await done;
      expect(did).toEqual(['loaded']);
    }
  });

  test('a worker that never answers is waited for so long and no longer', async () => {
    const { did, done } = pressed(async told => ({ answersUs: true, ask: message => void told.push(message.type) }), 5);
    await done;
    expect(did).toEqual(['fy-release-check', 'loaded']);
    // Long enough for a slow phone line (14 s measured at 1.6 Mbit/s), and a person stands before the button.
    expect(NEWEST_WAIT_MS).toBeGreaterThanOrEqual(20_000);
    expect(NEWEST_WAIT_MS).toBeLessThanOrEqual(30_000);
  });
});

const SAME: SiteApp = { kind: 'same' };
const UNKNOWN: SiteApp = { kind: 'unknown' };
const OTHER: SiteApp = { kind: 'other', script: NEW };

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
    reloadFor: script => {
      reloadedFor.push(script);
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
  test('it says the app is not here, looks again, and reloads once a reload brings another', async () => {
    const w = watched([SAME, SAME, OTHER]);
    await w.settle();
    await w.later();
    expect([w.told, w.reloadedFor]).toEqual([['not-yet', 'not-yet'], []]);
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

  test('a press looks at once and is answered, and a running look answers for it instead of a second one', async () => {
    const slow = Promise.withResolvers<SiteApp>();
    const w = watched([SAME, SAME, slow.promise, SAME]);
    await w.settle();
    w.watch.lookNow();
    await w.settle();
    expect(w.told).toEqual(['not-yet', 'still-not-yet']);
    await w.later(); // A look by the clock is running when the person presses.
    w.watch.lookNow();
    expect(w.looks()).toBe(3);
    slow.resolve(SAME);
    await w.settle();
    expect(w.told).toEqual(['not-yet', 'still-not-yet', 'still-not-yet']);
    await w.later();
    expect(w.told.at(-1)).toBe('not-yet'); // The press is answered once.
  });

  test('another app that a reload already tried: no claim, and still looking', async () => {
    const w = watched([OTHER], false);
    await w.settle();
    expect(w.told).toEqual(['unknown']);
    expect(w.timers).toHaveLength(1);
  });

  test('a page that was left neither speaks, reloads nor looks again', async () => {
    const w = watched([OTHER]);
    w.watch.stop();
    await w.settle();
    w.watch.lookNow();
    await w.settle();
    expect([w.told, w.reloadedFor, w.timers, w.looks()]).toEqual([[], [], [], 1]);
  });
});
