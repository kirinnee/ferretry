/**
 * The daemon's end of the call meter (docs/call-meter.md). The main thread does three small things: it hears a ferret's
 * tail feed and hands the worker (ferret, call id, place in the transcript, edge, time) for each tool call and result,
 * it ticks the worker every 2 s, and it asks it for rows. The call's TEXT is dropped at the door, here: it is never
 * copied into a message. Nothing reads /proc here. A worker that dies is started again after 1, 5 and 25 minutes, then
 * not until the next daemon start; while it is down nothing is measured and a row asked for is simply absent.
 */
import type { Cancel, Clock, WorkerHandle, WorkersPort } from '@ferretry/kernel/contract';
import { milliseconds, epochMs } from '@ferretry/std';
import type { FerretId } from '@ferretry/kernel/contract';
import type { TailFeed } from '@ferretry/core-ferrets/contract';
import { CallMeterStore, type CallMeterApi, type CallMeterRow } from '../../../contract/call-meter.ts';
import { LIMITS } from '../../lib/call-meter/meter.ts';
import type { FromMeter, ToMeter } from './wire.ts';

/** The worker program, a module of this package: a compiled binary embeds it and resolves it by its file stem. */
export const CALL_METER_WORKER_URL = new URL('../../worker/call-meter.worker.ts', import.meta.url);

const RESTART_AFTER_MS = [60_000, 5 * 60_000, 25 * 60_000] as const;
const ROOT_FRESH_MS = 60_000;
const ROOT_RETRY_MS = 10_000;
const ASK_DEADLINE_MS = 5_000;
const DROPPED_LOG_EVERY_MS = 3_600_000;

/**
 * A pane's `processIdentity()` is `handle:pid:start` (a convention of the runners, `paneIdentityKey`): the pid and the
 * start are its last two parts. Read here, in the one place. Anything else is no process, so no number is guessed.
 */
export function parseProcessIdentity(text: string | undefined): { pid: number; start: number } | undefined {
  const parts = text?.split(':') ?? [];
  const pid = Number(parts.at(-2));
  const start = Number(parts.at(-1));
  return parts.length >= 3 && Number.isSafeInteger(pid) && Number.isSafeInteger(start) && pid > 0 && start >= 0
    ? { pid, start }
    : undefined;
}

export interface CallMeterPorts {
  readonly workers: Pick<WorkersPort, 'start'>;
  readonly clock: Pick<Clock, 'after' | 'every' | 'nowMs'>;
  /** The tail feed, or undefined until the daemon has wired it. */
  readonly feed: () => TailFeed | undefined;
  /** `handle:pid:start` of the ferret's pane, or undefined. */
  readonly identity: (ferret: string) => Promise<string | undefined>;
  /** The machine is busy: look 10 s apart instead of 2. */
  readonly shed: () => boolean;
  /** The ferrets that are not stopped. */
  readonly live: () => Promise<readonly string[]>;
  readonly warn: (sentence: string) => void;
}

export interface CallMeterClient extends CallMeterApi {
  /** A ferret was removed (`ferrets.changed` with `gone`): its rows go. */
  gone(ferret: string): void;
  /** A ferret stopped: stop hearing it. */
  stopped(ferret: string): void;
  /** Follows the ferrets that are live and lets go of the rest. */
  adopt(): Promise<void>;
  close(): void;
}

interface Followed {
  readonly abort: AbortController;
  /** Edges are handed over in the order they were heard. */
  chain: Promise<void>;
  rootAt: number;
  root: string | undefined;
}

export function callMeterClient(ports: CallMeterPorts): CallMeterClient {
  const followed = new Map<string, Followed>();
  const asking = new Map<number, (rows: readonly CallMeterRow[]) => void>();
  let worker: WorkerHandle | undefined;
  let restarts = 0;
  let down = false;
  let closed = false;
  let next = 0;
  let loggedAt = -Infinity;
  const cancels: Cancel[] = [];

  const post = (message: ToMeter): void => {
    try {
      worker?.post(message);
    } catch {
      // a worker that cannot be posted to is ending: its exit is handled below
    }
  };

  const start = (): void => {
    if (closed || down) return;
    const handle = ports.workers.start(CALL_METER_WORKER_URL, { name: 'call-meter', state: [CallMeterStore], env: {} });
    worker = handle;
    // A new thread knows no pane yet.
    for (const f of followed.values()) {
      f.root = undefined;
      f.rootAt = -Infinity;
    }
    handle.onMessage(raw => {
      const m = raw as FromMeter;
      if (m.t === 'rows') {
        asking.get(m.req)?.(m.rows);
        asking.delete(m.req);
      } else if (ports.clock.nowMs() - loggedAt > DROPPED_LOG_EVERY_MS) {
        loggedAt = ports.clock.nowMs();
        ports.warn(`the call meter turned away ${m.n} calls or rows at its limits`);
      }
    });
    handle.onExit(() => {
      if (worker === handle) worker = undefined;
      for (const answer of asking.values()) answer([]);
      asking.clear();
      const wait = RESTART_AFTER_MS[restarts++];
      if (wait === undefined || closed) {
        down = true;
        return;
      }
      ports.warn(`the call meter's thread ended; it starts again in ${wait / 60_000} min`);
      cancels.push(ports.clock.after(milliseconds(wait), start));
    });
  };

  /** Hands over the pane's process when it changed; asked at most once a minute per ferret. */
  const rootOf = async (ferret: string, f: Followed): Promise<void> => {
    const now = ports.clock.nowMs();
    if (now - f.rootAt < (f.root === undefined ? ROOT_RETRY_MS : ROOT_FRESH_MS)) return;
    f.rootAt = now;
    const text = await ports.identity(ferret).catch(() => undefined);
    if (text === f.root) return;
    f.root = text;
    const root = parseProcessIdentity(text);
    post({ t: 'root', ferret, ...(root === undefined ? {} : { pid: root.pid, start: root.start }) });
  };

  const hear = async (ferret: string, f: Followed, feed: TailFeed): Promise<void> => {
    try {
      for await (const event of feed.subscribe(ferret as FerretId, 'end', { signal: f.abort.signal })) {
        if (event.type !== 'record') continue;
        const { kind, tool, source, at } = event.record;
        if ((kind !== 'tool-call' && kind !== 'tool-result') || tool === undefined) continue;
        const id = tool.id;
        const now = ports.clock.nowMs();
        const when = at === undefined ? now : epochMs(at);
        // Only these fields are read from the record: its text and the tool's name are never touched.
        const place =
          kind === 'tool-call' && source?.identity !== undefined
            ? { file: source.identity, offset: source.offset }
            : undefined;
        if (kind === 'tool-call' && place === undefined) continue;
        f.chain = f.chain.then(async () => {
          if (place === undefined) return post({ t: 'end', ferret, id, at: when, now });
          await rootOf(ferret, f);
          post({ t: 'start', ferret, id, ...place, at: when, now });
        });
      }
    } catch {
      // the feed ended or refused: `adopt` follows the ferret again if it is still live
    }
    if (followed.get(ferret) === f) followed.delete(ferret);
  };

  const follow = (ferret: string): void => {
    const feed = ports.feed();
    if (feed === undefined || followed.has(ferret) || followed.size >= LIMITS.ferrets) return;
    const f: Followed = { abort: new AbortController(), chain: Promise.resolve(), rootAt: -Infinity, root: undefined };
    followed.set(ferret, f);
    void hear(ferret, f, feed);
  };

  const unfollow = (ferret: string): void => {
    followed.get(ferret)?.abort.abort();
    followed.delete(ferret);
  };

  const stopped = (ferret: string): void => {
    unfollow(ferret);
    post({ t: 'ended', ferret });
  };

  let begun = false;
  cancels.push(
    ports.clock.every(milliseconds(LIMITS.lookEveryMs), () =>
      post({ t: 'tick', now: ports.clock.nowMs(), shed: ports.shed() }),
    ),
  );

  return {
    async rows(ferret, file) {
      if (worker === undefined) return [];
      const req = next++;
      const answered = new Promise<readonly CallMeterRow[]>(resolve => {
        const cancel = ports.clock.after(milliseconds(ASK_DEADLINE_MS), () => {
          asking.delete(req);
          resolve([]);
        });
        asking.set(req, rows => {
          cancel();
          resolve(rows);
        });
      });
      post({ t: 'rows', req, ferret, file });
      return await answered;
    },
    gone(ferret) {
      unfollow(ferret);
      post({ t: 'gone', ferret });
    },
    stopped,
    async adopt() {
      // The thread starts at the first look at who is live, a few seconds after boot, never inside the build.
      if (!begun) {
        begun = true;
        start();
      }
      const live = new Set(await ports.live().catch(() => []));
      for (const ferret of [...followed.keys()]) if (!live.has(ferret)) stopped(ferret);
      for (const ferret of live) follow(ferret);
    },
    close() {
      closed = true;
      for (const cancel of cancels.splice(0)) cancel();
      for (const ferret of [...followed.keys()]) unfollow(ferret);
      for (const answer of asking.values()) answer([]);
      asking.clear();
      void worker?.terminate();
      worker = undefined;
    },
  };
}
