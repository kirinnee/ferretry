/**
 * WHAT THE AGENTS PAGE BELIEVES ABOUT AN INSTALL (pure: no React, no clock of its own, no IO).
 *
 * One rule runs through it: the daemon's progress is the only truth about what runs. The page keeps no second memory of an install;
 * it keeps this state, and every read, answer and press goes through {@link step}. Two sets matter:
 *   OWN    the tools this page's own request is installing, until that request answers (then it is empty at once, whatever it said);
 *   FOUND  what the daemon says runs now and is not own (a reload, a second device, a request that was refused).
 * A read is numbered when it is sent; one sent before the last start or end of an own request says nothing about it and is dropped.
 * A found tool is ticked ONCE, when it first shows as running (a person's later untick is not overruled by the next read).
 */

export type Stage = 'waiting' | 'installing' | 'checking' | 'done' | 'failed';
export interface Item {
  readonly harness: string;
  readonly how: string;
  readonly stage: Stage;
  readonly sentence?: string | undefined;
  /** The download so far, when the daemon counted it (only while the stage is "installing"): absent is "not known". */
  readonly bytes?: { readonly received: number; readonly total: number } | undefined;
}
export interface Progress {
  readonly running: boolean;
  readonly items: readonly Item[];
}
const RUNNING: readonly Stage[] = ['waiting', 'installing', 'checking'];

export interface Watch {
  readonly own: ReadonlySet<string>;
  readonly found: ReadonlySet<string>;
  /** Found tools already ticked, for as long as they keep running. */
  readonly seen: ReadonlySet<string>;
  readonly progress: Progress | null;
  /** The words of each tool that failed (the newest answer replaces the old words). */
  readonly failed: Readonly<Record<string, string>>;
  /** Ticked tools that were neither here nor running when the person went on while another install ran: the closing page names them. */
  readonly deferred: ReadonlySet<string>;
  readonly sent: number;
  readonly dropUpTo: number;
  readonly now: number;
  readonly lastOk: number;
  readonly moved: { readonly sig: string; readonly at: number };
  readonly ownAt: number;
}

export type Answer =
  | { readonly kind: 'done' }
  | { readonly kind: 'failed'; readonly words: Readonly<Record<string, string>> }
  | { readonly kind: 'busy' }
  | { readonly kind: 'error' };

export type Event =
  | { readonly type: 'time'; readonly now: number }
  | { readonly type: 'sent' }
  | { readonly type: 'read'; readonly id: number; readonly now: number; readonly progress: Progress }
  | { readonly type: 'lost'; readonly id: number; readonly now: number }
  | { readonly type: 'started'; readonly keys: readonly string[]; readonly now: number }
  | { readonly type: 'answered'; readonly answer: Answer; readonly now: number }
  | { readonly type: 'went-on'; readonly ticked: readonly string[]; readonly here: ReadonlySet<string> };

/** What an event asks of the page besides the new state: tools to tick (once), and "nothing found runs now: read what is installed". */
export interface Out {
  readonly state: Watch;
  readonly tick: readonly string[];
  readonly letGo: boolean;
}

const none: ReadonlySet<string> = new Set();
/** A fresh page. `seen` is what an earlier visit remembered (tools already ticked while they ran): the next read prunes it. */
export const initial = (now: number, seen: ReadonlySet<string> = none): Watch => ({
  own: none,
  found: none,
  seen,
  progress: null,
  failed: {},
  deferred: none,
  sent: 0,
  dropUpTo: 0,
  now,
  lastOk: now,
  moved: { sig: '', at: now },
  ownAt: now,
});

const runningOf = (progress: Progress): ReadonlySet<string> =>
  new Set(
    progress.running ? progress.items.filter(item => RUNNING.includes(item.stage)).map(item => item.harness) : [],
  );

export function step(state: Watch, event: Event): Out {
  const same = { state, tick: [], letGo: false };
  switch (event.type) {
    case 'time':
      return { ...same, state: { ...state, now: Math.max(state.now, event.now) } };
    case 'sent':
      return { ...same, state: { ...state, sent: state.sent + 1 } };
    case 'lost':
      return { ...same, state: { ...state, now: Math.max(state.now, event.now) } };
    case 'started':
      return {
        ...same,
        state: {
          ...state,
          own: new Set(event.keys),
          found: new Set([...state.found].filter(key => !event.keys.includes(key))),
          failed: Object.fromEntries(Object.entries(state.failed).filter(([key]) => !event.keys.includes(key))),
          progress: null,
          dropUpTo: state.sent,
          ownAt: event.now,
          now: event.now,
        },
      };
    case 'answered': {
      const { answer } = event;
      const failed = { ...state.failed, ...(answer.kind === 'failed' ? answer.words : {}) };
      return {
        ...same,
        state: { ...state, own: none, failed, progress: null, dropUpTo: state.sent, now: event.now },
      };
    }
    case 'went-on':
      return {
        ...same,
        state: {
          ...state,
          deferred: new Set(
            event.ticked.filter(key => !event.here.has(key) && !state.found.has(key) && !state.own.has(key)),
          ),
        },
      };
    case 'read': {
      if (event.id <= state.dropUpTo) return same;
      const running = runningOf(event.progress);
      // Between the two halves of one request the daemon says an install runs and lists no running tool: what was found stays as it was.
      const between = event.progress.running && running.size === 0;
      const found = between ? state.found : new Set([...running].filter(key => !state.own.has(key)));
      const tick = [...found].filter(key => !state.seen.has(key));
      const sig = JSON.stringify([
        event.progress.running,
        // WHICH tool is at WHICH step: another tool starting is a change too.
        ...[...found].sort().map(key => `${key}:${event.progress.items.find(item => item.harness === key)?.stage}`),
      ]);
      const next: Watch = {
        ...state,
        found,
        // A tool that runs again has no old failure to show: the words of its last try are gone.
        failed: Object.fromEntries(Object.entries(state.failed).filter(([key]) => !running.has(key))),
        seen: between ? state.seen : new Set([...state.seen, ...found].filter(key => running.has(key))),
        progress: event.progress,
        dropUpTo: event.id,
        lastOk: event.now,
        now: Math.max(state.now, event.now),
        moved: sig === state.moved.sig ? state.moved : { sig, at: event.now },
      };
      return {
        state: next,
        tick,
        letGo: foreign(state) && !foreign(next),
      };
    }
  }
}

export const running = (state: Watch): ReadonlySet<string> => new Set([...state.own, ...state.found]);
/**
 * An install that is not this page's own runs: tools the daemon names as running, or the daemon says one runs while no item shows it
 * (the gap between the two halves of a mixed request). Next waits for it.
 */
export const foreign = (state: Watch): boolean =>
  state.found.size > 0 || (state.own.size === 0 && state.progress?.running === true);
const slow = (state: Watch, slowMs: number): boolean => foreign(state) && state.now - state.moved.at >= slowMs;
export const blind = (state: Watch, slowMs: number): boolean =>
  (running(state).size > 0 || foreign(state)) && state.now - state.lastOk >= slowMs;
/** What Next does now: wait (a found install runs), go on installing nothing (it has been slow or unseen for a while), or install. */
export const nextAction = (state: Watch, slowMs: number): 'wait' | 'go-on' | 'install' =>
  state.own.size > 0
    ? 'wait'
    : !foreign(state)
      ? 'install'
      : slow(state, slowMs) || blind(state, slowMs)
        ? 'go-on'
        : 'wait';

/** The cards to draw: the daemon's items, with the newest failure words, and a card for a failure the daemon's list no longer holds. */
export function cards(state: Watch): readonly Item[] {
  // An item that still waits or runs is only true while the daemon says an install runs.
  const listed = (state.progress?.items ?? [])
    .filter(item => state.progress?.running === true || !RUNNING.includes(item.stage))
    .map(item =>
      item.stage === 'failed' && state.failed[item.harness] !== undefined
        ? { ...item, sentence: state.failed[item.harness] }
        : item,
    );
  const missing = Object.entries(state.failed)
    .filter(([key]) => !listed.some(item => item.harness === key))
    .map(([harness, sentence]): Item => ({ harness, how: '', stage: 'failed', sentence }));
  return [...listed, ...missing];
}

/** The line of a card: only on a found card that still runs, and for an own install only the one line. */
export function noteOf(state: Watch, key: string, label: string, slowMs: number): string | undefined {
  const live = state.progress?.items.some(item => item.harness === key && RUNNING.includes(item.stage)) === true;
  return live && state.found.has(key) && slow(state, slowMs)
    ? `Still installing. You can go on; ${label} is added when it is ready.`
    : undefined;
}
export const ownNote = (state: Watch, slowMs: number): string | undefined =>
  state.own.size > 0 && state.now - state.ownAt >= slowMs
    ? 'Still installing. You can reload this page; the install goes on.'
    : undefined;
