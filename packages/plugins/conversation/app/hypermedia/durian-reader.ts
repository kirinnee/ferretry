import type { ReadMessage } from './parse-message.ts';
import { DOCUMENT_BYTES_PER_BYTE, exceedsMessageCap, exceedsPreParseLimits } from './limits.ts';
import { type ReadRequest, isWorkerMessage, type WorkerMessage } from './durian-wire.ts';

/**
 * THE PAGE'S SIDE OF READING A MESSAGE: it asks the Durian worker (`durian-worker.ts`) and keeps what comes back (r12 H11).
 *
 * WHY. Durian's parser runs on the thread that draws the page, and a parse of text that looks ordinary can take seconds; no
 * timer or try/catch on that thread can stop a loop that is running, and an agent's message (quoted web text included) is read
 * again every time a chat opens. So the parse runs in a worker, and THIS file's one hard rule is the budget: a parse that has
 * not answered in {@link PARSE_BUDGET_MS} is ended with `terminate()`, the only thing that can end it, and that message is
 * shown as the plain text it is, with a note that says so.
 *
 * WHAT IT KEEPS.
 *  - ONE WORKER, ONE PARSE AT A TIME, AND NO TEXT WAITS LONG FOR A SLOW ONE: a parse that runs longer than {@link PATIENCE_MS} while others
 *    wait keeps its worker for itself, and a new one reads them; beside {@link MOST_ASIDE} such it is ended, once, and read after them. The budget is the
 *    time a parse takes, not the time it waited, and a killed parse never takes a neighbour with it. The worker says `ready` first, so loading its code is not
 *    counted against the first message.
 *  - ONE SLOW MOMENT IS NOT KEPT. An honest text may take many times its usual time on a busy machine, so the first time it is read once more by itself as soon as
 *    nothing waits, and stands without a note until then; only a second time is kept. A text that waited for a worker that did not come is read
 *    when one does, or when it is opened again.
 *  - A BOUNDED CACHE OF OUTCOMES, by the message's own text (never a hash: a collision would draw one message as another),
 *    for a reader that has finished AND for one that was killed twice, so a message that never ends is not parsed again every time
 *    the chat opens or scrolls. It is bounded by weight, so a few huge messages cannot hold the page's memory.
 *  - ONE ASK PER MESSAGE ON SCREEN, THE LATEST. A message that is still streaming changes many times a second; each change
 *    replaces the one waiting for it (nothing queues behind itself), and a streaming message is asked for at most once per
 *    {@link STREAM_INTERVAL_MS}. While the next answer is awaited the last one stays drawn, so a growing message does not
 *    blink to plain text and back.
 *
 * A message that is over the author's cap ({@link exceedsMessageCap}) or over a pre-parse limit ({@link exceedsPreParseLimits}; not a FILE's text) never reaches the worker, and where there is no worker
 * at all (the build did not make one, or the browser refused it) a message is shown as text, never as nothing.
 */

/**
 * How long a parse may run, from the moment the worker is asked, before the worker is terminated. The page's main thread is free
 * the whole time (the parse is in the worker) and no other text waits for it ({@link PATIENCE_MS}), so this is only how long a text may stay
 * undrawn before the page says that it will not be drawn. Honest texts take far less: one with four parts 42 ms, and 564 ms where other work left Chrome a sixth of its speed.
 */
export const PARSE_BUDGET_MS = 5_000;
/** How long a parse may keep the texts behind it waiting. */
export const PATIENCE_MS = 1_500;
/** How many parses may run beside the one that reads the texts in turn. */
const MOST_ASIDE = 2;
/** How long a worker may take to say it is loaded before it is given up on (a cold start on a phone over a slow link is seconds). */
export const STARTUP_BUDGET_MS = 8_000;
/** The least time between two asks for the same streaming message. */
export const STREAM_INTERVAL_MS = 100;
/** The most the cache may hold, in characters: a source counts once, a read document up to {@link DOCUMENT_WEIGHT} times more. */
export const CACHE_WEIGHT = 16_000_000;
/** How many word lists the reader keeps a number for: a page has one, a board of tasks one for each task on screen. */
const MOST_LISTS = 200;
/** What a read document weighs against its source: the most `limits.ts` lets it be (most are far less). */
const DOCUMENT_WEIGHT = DOCUMENT_BYTES_PER_BYTE;

/** Why a message is plain text: too slow, the parse failed, no worker is available, or it is over a cap. */
/** `capped`: over the author's cap (shown as text, no note, as before). `limit`: over a pre-parse limit, never asked of the worker (r12 H11a). The rest are the worker's answer or its absence. */
type PlainReason = 'slow' | 'failed' | 'unavailable' | 'text' | 'limit' | 'capped';

/** What a message is, now: being read, read, or plain text (with the note that says so). */
export type Reading =
  | { readonly kind: 'pending' }
  | {
      readonly kind: 'rich';
      readonly read: ReadMessage;
      /** The text this document was read from. */
      readonly source: string;
      /** The id prefix this document was read with: the same for every message of the same text, so the document can be kept. */
      readonly prefix: string;
    }
  | { readonly kind: 'plain'; readonly reason: PlainReason };

const PENDING: Reading = { kind: 'pending' };
const plain = (reason: PlainReason): Reading => ({ kind: 'plain', reason });
const OVER_CAP: Reading = plain('capped');
const OVER_LIMIT: Reading = plain('limit');

/** The slice of a `Worker` the reader uses. */
export interface WorkerLike {
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
  postMessage(message: unknown): void;
  terminate(): void;
}

/** The clock and timers the reader uses, so a test can run them. */
export interface Timers {
  readonly set: (run: () => void, ms: number) => unknown;
  readonly clear: (handle: unknown) => void;
  readonly now: () => number;
}

const SYSTEM_TIMERS: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => performance.now(),
};

export interface ReaderDeps {
  /** Starts a worker. A rejection (the build has none, the browser refused it) means no worker is available. */
  readonly spawn: () => Promise<WorkerLike>;
  readonly timers?: Timers;
  readonly parseBudgetMs?: number;
  readonly startupBudgetMs?: number;
  readonly streamIntervalMs?: number;
  readonly cacheWeight?: number;
}

/** A least-recently-used map bounded by weight, not by count. */
class WeightedLru {
  private readonly entries = new Map<string, { readonly reading: Reading; readonly weight: number }>();
  private total = 0;
  constructor(private readonly capacity: number) {}

  get(source: string): Reading | undefined {
    const entry = this.entries.get(source);
    if (entry === undefined) return undefined;
    this.entries.delete(source);
    this.entries.set(source, entry);
    return entry.reading;
  }

  set(source: string, reading: Reading): void {
    this.entries.delete(source);
    const weight = 1 + source.length * (reading.kind === 'rich' ? 1 + DOCUMENT_WEIGHT : 1);
    this.entries.set(source, { reading, weight });
    this.total = [...this.entries.values()].reduce((sum, entry) => sum + entry.weight, 0);
    for (const [oldest, entry] of this.entries) {
      if (this.total <= this.capacity || this.entries.size === 1) break;
      this.entries.delete(oldest);
      this.total -= entry.weight;
    }
  }
}

/** One message on screen: what it last asked for, and the last document it drew. */
export interface Slot {
  /** The ask waiting to be sent: replaced by every newer one. `order` says which ask it was, counted per slot. */
  job:
    | {
        readonly source: string;
        readonly arriving: boolean;
        readonly order: number;
        readonly file: string | undefined;
        readonly words: string;
        /** It had to make room, or was too slow: this time it runs to its end. */
        readonly again?: true;
      }
    | undefined;
  /** The last document this message drew, kept while its next one is awaited. */
  drawn: Reading | undefined;
  /** The order of the ask `drawn` answers. An answer to an older ask never replaces it: the latest ask wins, never the latest answer. */
  drawnOrder: number;
  /** Whether the ask `drawn` answers was a streaming one: only then may the document stand in for the text that ends the stream. */
  drawnArriving: boolean;
  /** The file key `drawn` was read for (`undefined`: a message). A file keeps its drawing only for the same key. */
  drawnFile: string | undefined;
  /** The text this slot LAST asked for: the one text a reading may be drawn into it for (`draw`), unless that ask is streaming. */
  asked: string | undefined;
  /** Whether the ask above is a streaming one (`arriving`): its text grows, so an older streamed answer is a prefix of it. */
  askedArriving: boolean;
  /** How many asks this slot has made. */
  asks: number;
  /** When this slot's last ask was sent. */
  lastSent: number;
  /** A pending delayed ask (a streaming message asked for again too soon). */
  timer: unknown;
}

interface Running {
  readonly id: number;
  readonly slot: Slot;
  readonly order: number;
  readonly source: string;
  readonly arriving: boolean;
  readonly file: string | undefined;
  readonly words: string;
  readonly worker: WorkerLike;
  readonly timer: unknown;
  readonly patience: unknown;
  readonly again: boolean;
  /** It has run longer than the texts behind it wait. */
  late: boolean;
}

/** A text on screen that is read by itself as soon as nothing waits. */
interface Later {
  readonly slot: Slot;
  readonly source: string;
  readonly file: string | undefined;
  readonly words: string;
  /** No worker could be had: it does not ask for one, it waits until there is one. */
  readonly needsWorker: boolean;
}

/**
 * The cache key of a text: a file's is read under other limits than a message's, and a text read with a word list is another document than
 * the same text read without, so they are kept apart. `list` is the number the reader gave that list (0: none).
 */
const cacheKey = (source: string, file: boolean, list: number): string =>
  `${file ? '\u0000file\u0000' : ''}${list === 0 ? '' : `\u0000words ${String(list)}\u0000`}${source}`;

/** The id prefix of a message: made of its text, so it is the same every time the message is read (and so cached). */
export function idPrefixOf(source: string): string {
  // cyrb53: a decoration of an id, never a key, so a collision costs nothing but two messages sharing an anchor.
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < source.length; index++) {
    const code = source.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `dh-${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}-`;
}

export interface DurianReader {
  /** A fresh slot for one message on screen. */
  slot(): Slot;
  /** What the message is now: from the cache, else (a streaming text, or the end of a stream) the document it last drew, else pending: a rewrite is plain until read. Stable until something changes. */
  snapshot(slot: Slot, source: string, arriving: boolean, file?: string, words?: string): Reading;
  /** Asks for the message to be read (the latest ask of a slot replaces its earlier one). `words` is its word list (`prose-words.ts`). */
  want(slot: Slot, source: string, arriving: boolean, file?: string, words?: string): void;
  /** Starts the worker if there is none and nothing is starting it, so the first text read waits for no load. */
  warm(): void;
  /** The message is gone from the screen: its waiting ask is dropped. */
  release(slot: Slot): void;
  subscribe(listener: () => void): () => void;
}

/** The reader over one worker at a time. See the file's header. */
export function createDurianReader(deps: ReaderDeps): DurianReader {
  const timers = deps.timers ?? SYSTEM_TIMERS;
  const parseBudget = deps.parseBudgetMs ?? PARSE_BUDGET_MS;
  const patience = Math.min(PATIENCE_MS, parseBudget);
  const startupBudget = deps.startupBudgetMs ?? STARTUP_BUDGET_MS;
  const streamInterval = deps.streamIntervalMs ?? STREAM_INTERVAL_MS;
  const capacity = deps.cacheWeight ?? CACHE_WEIGHT;
  const settled = [new WeightedLru(capacity / 2), new WeightedLru(capacity / 2)] as const;
  /** What a text is for now and is not kept as: too slow once, or no worker. A text in here is read again. */
  const passing = new WeightedLru(capacity / 8);
  const listeners = new Set<() => void>();
  const waiting: Slot[] = [];
  let later: readonly Later[] = [];
  /** The slow parses, each with the worker it keeps. */
  const aside = new Set<Running>();
  let worker: WorkerLike | undefined;
  let ready = false;
  let starting = false;
  let startupTimer: unknown;
  let running: Running | undefined;
  let nextId = 1;
  // The word lists met lately, each once: a key holds the list's number, not its words. A number is never given twice, so a list that
  // was let go and comes back is only read again.
  const lists = new Map<string, number>();
  let nextList = 1;
  const listOf = (words: string): number => {
    if (words === '') return 0;
    const number = lists.get(words) ?? nextList++;
    lists.delete(words);
    lists.set(words, number);
    if (lists.size > MOST_LISTS) lists.delete(lists.keys().next().value as string);
    return number;
  };

  const cached = (source: string, arriving: boolean, file: boolean, words: string): Reading | undefined => {
    if (exceedsMessageCap(source)) return OVER_CAP;
    const key = cacheKey(source, file, listOf(words));
    const known = settled[arriving ? 1 : 0].get(key);
    if (known !== undefined) return known;
    // THE PRE-PARSE LIMITS (r12 H11a) COME BEFORE THE WORKER IS ASKED: one linear pass over the text on this thread, and a message
    // over a limit is plain text without a worker ever being started for it. The outcome is kept, so the pass runs once per text.
    // A FILE is not held to them (the parse budget and the author's cap decide): the chat and Work texts keep them.
    if (file || !exceedsPreParseLimits(source)) return undefined;
    settled[arriving ? 1 : 0].set(key, OVER_LIMIT);
    return OVER_LIMIT;
  };
  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };
  /**
   * THE ONE WAY A READING IS DRAWN INTO A SLOT, from the cache or from the worker alike, and only for an ask newer than the one
   * the slot already draws (the latest ask wins, never the latest answer):
   *  - A REWRITE (the slot's latest ask is not streaming, or the answered one was not) draws only a document read from the text the
   *    slot LAST asked for: an answer to a text it has since moved on from is kept for that text (another slot may ask for it), never
   *    drawn here over the newer, and no intermediate text is ever drawn.
   *  - A STREAMING ask (both are streaming) draws any newer answer: a message grows one parse at a time, so an answer that comes
   *    after a newer delta was sent is a prefix of the newer text, and the order rule alone stops a jump back.
   *  - PLAIN TEXT RETIRES THE DOCUMENT. When the slot's latest ask is answered as plain text (over a limit, too slow, failed, no worker,
   *    or the worker said so) the slot draws that text as it is: the document it held was of an older text and is never drawn again.
   */
  const draw = (
    slot: Slot,
    order: number,
    source: string,
    arriving: boolean,
    reading: Reading,
    file: string | undefined,
  ): void => {
    if (order <= slot.drawnOrder) return;
    if (reading.kind === 'plain') {
      if (source !== slot.asked) return;
      slot.drawn = undefined;
      slot.drawnOrder = order;
      return;
    }
    if (reading.kind !== 'rich') return;
    if (reading.source !== slot.asked && !(arriving && slot.askedArriving)) return;
    slot.drawn = reading;
    slot.drawnOrder = order;
    slot.drawnArriving = arriving;
    slot.drawnFile = file;
  };
  /**
   * WHAT A SLOT SHOWS WHILE THE TEXT IT IS ASKED FOR IS BEING READ (E20 round 8, the lead's ruling). A REWRITE (a text that is not
   * streaming) is shown as its own plain text until its reading comes: the older document, whatever it said, is never drawn under
   * the new text's proof provider, and the box keeps the layout steady meanwhile. Two exceptions keep what is the SAME message:
   *  - a STREAMING ask keeps the last document it drew (an older prefix of the text it is for; the order rule stops a jump back);
   *  - a text that EXTENDS the one last drawn (it starts with that document's source: the end of a stream, or a message that grows
   *    without the busy flag) keeps that prefix drawn, or the chat would blink to plain text at the end of every message and a live
   *    fence (an html frame) would unmount on every step. The drawn prefix is still all true of the new text, so it is not a rewrite.
   */
  const held = (slot: Slot, source: string, arriving: boolean, file: string | undefined): Reading | undefined => {
    const drawn = slot.drawn;
    if (drawn?.kind !== 'rich') return undefined;
    // A FILE keeps its last drawing while a rewrite of the SAME file is read (a ferret changing it must not flash it to raw text and
    // lose a step the reader opened), and never another file's, nor its own before it was masked (a different key).
    if (file !== undefined) return slot.drawnFile === file ? drawn : undefined;
    if (slot.drawnFile !== undefined) return undefined;
    if (arriving || drawn.source === source) return drawn;
    return drawn.source !== '' && source.startsWith(drawn.source) ? drawn : undefined;
  };
  const wasSlow = (key: string): boolean => {
    const known = passing.get(key);
    return known?.kind === 'plain' && known.reason === 'slow';
  };
  const withoutWorker = (key: string): Reading | undefined => (wasSlow(key) ? undefined : passing.get(key));
  /** The text is read when nothing waits. A streaming one is not: it is asked for again with its next words. */
  const postpone = (
    slot: Slot,
    source: string,
    arriving: boolean,
    file: string | undefined,
    words: string,
    needsWorker: boolean,
  ): void => {
    if (!arriving && slot.asked === source) later = [...later, { slot, source, file, words, needsWorker }];
  };
  const keep = (
    slot: Slot,
    order: number,
    source: string,
    arriving: boolean,
    reading: Reading,
    file: string | undefined,
    words: string,
  ): void => {
    const key = cacheKey(source, file !== undefined, listOf(words));
    const reason = reading.kind === 'plain' ? reading.reason : undefined;
    const first = reason === 'slow' && !wasSlow(key);
    if (first || reason === 'unavailable') {
      passing.set(key, reading);
      postpone(slot, source, arriving, file, words, !first);
    } else settled[arriving ? 1 : 0].set(key, reading);
    // Too slow once: it is still being read.
    if (!first) draw(slot, order, source, arriving, reading, file);
  };

  /** Ends a worker, whatever it was doing: the only thing that can stop a parse that is still running. */
  const end = (gone: WorkerLike): void => {
    gone.onmessage = null;
    gone.onerror = null;
    gone.onmessageerror = null;
    gone.terminate();
  };
  /** Ends the worker that reads the texts in turn. */
  const dropWorker = (): void => {
    const gone = worker;
    worker = undefined;
    ready = false;
    starting = false;
    if (startupTimer !== undefined) timers.clear(startupTimer);
    startupTimer = undefined;
    if (gone !== undefined) end(gone);
  };

  /** A parse is over with this outcome. Its worker goes on with the next text, unless it was kept for this one or is `broken`. */
  const finish = (done: Running, reading: Reading, broken = false): void => {
    timers.clear(done.timer);
    timers.clear(done.patience);
    if (aside.delete(done)) end(done.worker);
    else {
      running = undefined;
      if (broken) dropWorker();
    }
    keep(done.slot, done.order, done.source, done.arriving, reading, done.file, done.words);
    notify();
    pump();
  };

  /** No worker can be had: everything waiting is plain text, and the next ask tries again. */
  const unavailable = (): void => {
    dropWorker();
    for (const slot of waiting.splice(0)) {
      const job = slot.job;
      slot.job = undefined;
      if (job !== undefined) keep(slot, job.order, job.source, job.arriving, plain('unavailable'), job.file, job.words);
    }
    notify();
  };

  const parseOf = (from: WorkerLike): Running | undefined =>
    from === worker ? running : [...aside].find(each => each.worker === from);

  const onMessage = (from: WorkerLike, message: WorkerMessage): void => {
    if (message.kind === 'ready') {
      if (startupTimer !== undefined) timers.clear(startupTimer);
      startupTimer = undefined;
      ready = true;
      starting = false;
      pump();
      return;
    }
    const current = parseOf(from);
    if (current === undefined || current.id !== message.id) return;
    finish(
      current,
      message.kind === 'read'
        ? { kind: 'rich', read: { doc: message.doc }, source: current.source, prefix: idPrefixOf(current.source) }
        : plain(message.kind === 'text' ? 'text' : 'failed'),
    );
  };

  const start = (): void => {
    starting = true;
    startupTimer = timers.set(unavailable, startupBudget);
    deps.spawn().then(
      spawned => {
        if (!starting || worker !== undefined) {
          spawned.terminate();
          return;
        }
        worker = spawned;
        spawned.onmessage = event => {
          if (isWorkerMessage(event.data)) onMessage(spawned, event.data);
        };
        const crashed = (): void => {
          const current = parseOf(spawned);
          if (current === undefined) unavailable();
          else finish(current, plain('failed'), true);
        };
        spawned.onerror = crashed;
        spawned.onmessageerror = crashed;
      },
      () => {
        if (starting) unavailable();
      },
    );
  };

  /** Whether this text is being read beside the others: its answer is kept, so nobody asks for it a second time. */
  const isAside = (job: NonNullable<Slot['job']>): boolean =>
    [...aside].some(
      each =>
        each.source === job.source &&
        each.arriving === job.arriving &&
        each.words === job.words &&
        (each.file === undefined) === (job.file === undefined),
    );

  /** The next waiting ask that has to be read. One that another slot's parse has answered meanwhile is drawn from the cache, as `want` does. */
  const nextWaiting = (): Slot | undefined => {
    for (const slot of [...waiting]) {
      const job = slot.job;
      if (job !== undefined && isAside(job)) continue;
      waiting.splice(waiting.indexOf(slot), 1);
      const known = job === undefined ? undefined : cached(job.source, job.arriving, job.file !== undefined, job.words);
      if (job !== undefined && known === undefined) return slot;
      // The slot's next held draw is this one.
      if (job !== undefined && known !== undefined) draw(slot, job.order, job.source, job.arriving, known, job.file);
      slot.job = undefined;
    }
    return undefined;
  };

  /** When nothing waits, a text that stands plain for now is asked for once more, if it is still the one on screen. */
  const nextLater = (): Slot | undefined => {
    const next = later.find(each => ready || !each.needsWorker);
    if (next === undefined) return undefined;
    later = later.filter(each => each !== next);
    const { slot, source, file, words } = next;
    if (slot.asked !== source || slot.job !== undefined) return nextLater();
    slot.job = { source, arriving: false, order: ++slot.asks, file, words, again: true };
    waiting.push(slot);
    return nextWaiting() ?? nextLater();
  };

  /** Sends the next ask, starting the worker first if there is none. */
  function pump(): void {
    if (starting) return;
    if (running !== undefined) {
      const others = waiting.some(({ job }) => job !== undefined && job.source !== running?.source);
      const room = aside.size < MOST_ASIDE;
      if (!running.late || !others || (!room && running.again)) return;
      const slow = running;
      running = undefined;
      if (room) {
        // It keeps its worker, and the others get one of their own.
        aside.add(slow);
        worker = undefined;
        ready = false;
      } else {
        timers.clear(slow.timer);
        dropWorker();
        postpone(slow.slot, slow.source, slow.arriving, slow.file, slow.words, false);
      }
    }
    const next = nextWaiting() ?? nextLater();
    if (next?.job === undefined) return;
    if (worker === undefined || !ready) {
      waiting.unshift(next);
      start();
      return;
    }
    const { source, arriving, order, file, words, again = false } = next.job;
    next.job = undefined;
    next.lastSent = timers.now();
    const id = nextId++;
    const request: ReadRequest = {
      kind: 'read',
      id,
      source,
      idPrefix: idPrefixOf(source),
      arriving,
      ...(file === undefined ? {} : { file: true }),
      ...(words === '' ? {} : { words }),
    };
    const parse: Running = {
      id,
      slot: next,
      order,
      source,
      arriving,
      file,
      words,
      worker,
      again,
      late: false,
      timer: timers.set(() => finish(parse, plain('slow'), true), parseBudget),
      patience: timers.set(() => {
        parse.late = true;
        pump();
      }, patience),
    };
    running = parse;
    parse.worker.postMessage(request);
  }

  const enqueue = (slot: Slot): void => {
    if (!waiting.includes(slot)) waiting.push(slot);
    pump();
  };

  return {
    slot: () => ({
      job: undefined,
      drawn: undefined,
      drawnOrder: 0,
      drawnArriving: false,
      drawnFile: undefined,
      asked: undefined,
      askedArriving: false,
      asks: 0,
      lastSent: Number.NEGATIVE_INFINITY,
      timer: undefined,
    }),
    snapshot: (slot, source, arriving, file, words = '') =>
      cached(source, arriving, file !== undefined, words) ??
      withoutWorker(cacheKey(source, file !== undefined, listOf(words))) ??
      held(slot, source, arriving, file) ??
      PENDING,
    warm() {
      if (worker === undefined && !starting) start();
    },
    want(slot, source, arriving, file, words = '') {
      const order = ++slot.asks;
      slot.asked = source;
      slot.askedArriving = arriving;
      // ANOTHER FILE, or the same one once it is masked or unmasked: the drawing of the old key is dropped at once, for good.
      if (slot.drawnFile !== file && slot.drawn !== undefined) {
        slot.drawn = undefined;
        slot.drawnFile = undefined;
      }
      const known = cached(source, arriving, file !== undefined, words);
      if (known !== undefined) {
        slot.job = undefined;
        // What the message now shows is this ask's answer: nothing older may be drawn over it.
        draw(slot, order, source, arriving, known, file);
        return;
      }
      slot.job = { source, arriving, order, file, words };
      if (slot.timer !== undefined) return;
      const wait = slot.lastSent + streamInterval - timers.now();
      if (!arriving || wait <= 0) {
        enqueue(slot);
        return;
      }
      slot.timer = timers.set(() => {
        slot.timer = undefined;
        if (slot.job !== undefined) enqueue(slot);
      }, wait);
    },
    release(slot) {
      slot.job = undefined;
      if (slot.timer !== undefined) timers.clear(slot.timer);
      slot.timer = undefined;
      slot.asked = undefined;
      later = later.filter(each => each.slot !== slot);
      const at = waiting.indexOf(slot);
      if (at >= 0) waiting.splice(at, 1);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
