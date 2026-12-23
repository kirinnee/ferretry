import { describe, expect, test } from 'bun:test';
import { type AppSite, appSite, LOOK_EVERY_MS, type SiteApp, watchForNewerApp } from '../../../src/shell/newer-app.ts';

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

function site(answer: () => Response | Promise<Response>, options: { script?: string; storage?: 'refused' } = {}) {
  const kept = new Map<string, string>();
  const asked: unknown[] = [];
  let reloads = 0;
  const made = appSite({
    fetch: async (url, init) => {
      asked.push([url, init.cache]);
      return await answer();
    },
    script: () => ('script' in options ? options.script : '/assets/index-old.js'),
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

const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);

describe('which app this site has', () => {
  test('the list names the script this page runs: the same app, asked past every cache', async () => {
    const { made, asked } = site(() => new Response(list(OLD, ['index.html', 'assets/index-old.js'])));
    expect(await made.look()).toEqual({ kind: 'same' });
    expect(asked).toEqual([['/release-manifest.json', 'no-store']]);
  });

  test('the list does not name it: another app, by its commit', async () => {
    const { made } = site(() => new Response(list(NEW, ['index.html', 'assets/index-new.js'])));
    expect(await made.look()).toEqual({ kind: 'other', commit: NEW });
  });

  test('a page instead of a list, an error, no connection and no script of our own say nothing', async () => {
    for (const made of [
      site(() => new Response('<!doctype html>')).made,
      site(() => new Response(list(NEW, ['index.html']), { status: 500 })).made,
      site(() => Promise.reject(new Error('offline'))).made,
      site(() => new Response(list(NEW, ['index.html'])), { script: undefined }).made,
    ])
      expect(await made.look()).toEqual({ kind: 'unknown' });
  });

  test('it reloads once for one release, and never where it could not remember that', () => {
    const { made, reloads } = site(() => new Response(''));
    expect([made.reloadFor(OLD), made.reloadFor(OLD), made.reloadFor(NEW)]).toEqual([true, false, true]);
    expect(reloads()).toBe(2);
    const refused = site(() => new Response(''), { storage: 'refused' });
    expect(refused.made.reloadFor(NEW)).toBe(false);
    expect(refused.reloads()).toBe(0);
  });
});

function watched(answers: SiteApp[], reloadWorks = true) {
  const waiting: boolean[] = [];
  const reloadedFor: string[] = [];
  const timers: { run: () => void; ms: number }[] = [];
  let cleared = 0;
  const fake: AppSite = {
    look: async () => answers.shift() ?? { kind: 'unknown' },
    reloadFor: commit => {
      reloadedFor.push(commit);
      return reloadWorks;
    },
  };
  const stop = watchForNewerApp(fake, value => void waiting.push(value), {
    set: (run, ms) => timers.push({ run, ms }),
    clear: () => {
      cleared += 1;
    },
  });
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  };
  return { waiting, reloadedFor, timers, stop, settle, cleared: () => cleared };
}

describe('waiting for the new app', () => {
  test('the same app: it says so, looks again, and reloads by itself when another one is there', async () => {
    const w = watched([{ kind: 'same' }, { kind: 'unknown' }, { kind: 'other', commit: NEW }]);
    await w.settle();
    expect(w.waiting).toEqual([true]);
    for (let i = 0; i < 2; i += 1) {
      expect(w.timers[i]?.ms).toBe(LOOK_EVERY_MS);
      w.timers[i]?.run();
      await w.settle();
    }
    expect(w.waiting).toEqual([true]); // An unanswered look takes nothing back.
    expect(w.reloadedFor).toEqual([NEW]);
    expect(w.timers).toHaveLength(2); // The page is leaving: no further look.
  });

  test('another app that a reload already tried and did not help: no claim that one is coming', async () => {
    const w = watched([{ kind: 'other', commit: NEW }], false);
    await w.settle();
    expect(w.waiting).toEqual([false]);
    expect(w.timers).toHaveLength(1);
  });

  test('a page that was left neither speaks nor reloads', async () => {
    const w = watched([{ kind: 'other', commit: NEW }]);
    w.stop();
    await w.settle();
    expect([w.waiting, w.reloadedFor, w.timers]).toEqual([[], [], []]);
    expect(w.cleared()).toBe(1);
  });
});
