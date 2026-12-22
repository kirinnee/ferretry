/**
 * The daemon's end of the call meter (docs/call-meter.md): it hears a ferret's tail feed and hands the worker ids, places,
 * instants and one yes/no for each SHELL tool call and result (the call's TEXT is dropped here: only whether it asked for
 * the background is read, by a fixed test), ticks it every second, one tick at a time, and asks it for rows. A worker that
 * dies or hangs (a tick unanswered for 60 s) restarts after 1, 5 and 25 minutes, then not until the next daemon start.
 */
import type { FerretsApi, TailFeed } from '@ferretry/core-ferrets/contract';
import type { Cancel, Clock, FerretId, KernelPorts, WorkerHandle, WorkersPort } from '@ferretry/kernel/contract';
import { epochMs, milliseconds } from '@ferretry/std';
import { type CallMeterApi, type CallMeterRow, CallMeterStore } from '../../../contract/call-meter.ts';
import { LIMITS } from '../../lib/call-meter/meter.ts';
import type { FromMeter, ToMeter } from './wire.ts';

/** The worker program, a module of this package: a compiled binary embeds it and resolves it by its file stem. */
export const CALL_METER_WORKER_URL = new URL('../../worker/call-meter.worker.ts', import.meta.url);

const RESTART_AFTER_MS = [60_000, 5 * 60_000, 25 * 60_000] as const;
const ROOT_MS = 30_000;
const ASK_DEADLINE_MS = 5_000;
const HUNG_MS = 60_000;
const LOG_EVERY_MS = 3_600_000;
const ADOPT_EVERY_MS = 30_000;
/** Shell tools by name (Claude's, and Codex's: its commands run in a login shell that leads its own session), compared and dropped. */
const SHELLS = new Set(['Bash', 'exec_command', 'shell', 'shell_command', 'local_shell']);
/** Codex's answer to a command that outlives its yield time (the Conversation reader's `leftRunning` knows the same line): the command goes on, so the call is followed like a background one. Only its head is looked at, here, and never kept. */
const SESSION_ANSWER = /Process running with session ID \d{1,12}/u;
const ANSWER_HEAD = 600;

/** A pane's `processIdentity()` is `handle:pid:start`: the pid and the start are its last two parts. Anything else is no process. */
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
  /** The machine is busy: look half as often. */
  readonly shed: () => boolean;
  /** The ferrets that are not stopped, and every ferret that exists. */
  readonly live: () => Promise<readonly string[]>;
  readonly all: () => Promise<readonly string[]>;
  readonly warn: (sentence: string) => void;
}

export interface CallMeterClient extends CallMeterApi {
  /** A ferret stopped: stop hearing it. `gone`: it was removed, so its rows go too. */
  ended(ferret: string, gone: boolean): void;
  /** Follows the ferrets that are live and lets go of the rest. */
  adopt(): Promise<void>;
  close(): void;
}

interface Followed {
  readonly abort: AbortController;
  /** Edges are handed over in the order they were heard. */
  chain: Promise<void>;
  /** The shell calls whose result is still to come. */
  readonly shells: Map<string, boolean>;
  rootAt: number;
  root: string | undefined;
}

export function callMeterClient(ports: CallMeterPorts): CallMeterClient {
  const followed = new Map<string, Followed>();
  const asking = new Map<number, (rows: readonly CallMeterRow[]) => void>();
  const cancels: Cancel[] = [];
  let worker: WorkerHandle | undefined;
  let restarts = 0;
  let down = false;
  let closed = false;
  let next = 0;
  let ticking = 0;
  let loggedAt = -Infinity;
  const post = (message: ToMeter): void => {
    try {
      worker?.post(message);
    } catch {
      // a worker that cannot be posted to is ending: its exit is handled below
    }
  };
  const unfollow = (ferret: string): void => {
    followed.get(ferret)?.abort.abort();
    followed.delete(ferret);
  };
  /** The thread ended or hung: started again by the same back-off; after the last restart nothing is followed. */
  const lost = (handle: WorkerHandle): void => {
    if (worker !== handle) return;
    worker = undefined;
    ticking = 0;
    for (const answer of asking.values()) answer([]);
    asking.clear();
    const wait = RESTART_AFTER_MS[restarts++];
    if (wait === undefined || closed) {
      down = true;
      for (const ferret of [...followed.keys()]) unfollow(ferret);
      return;
    }
    ports.warn(`the call meter's thread ended; it starts again in ${wait / 60_000} min`);
    cancels.push(ports.clock.after(milliseconds(wait), start));
  };
  const start = (): void => {
    if (closed || down) return;
    const handle = ports.workers.start(CALL_METER_WORKER_URL, { name: 'call-meter', state: [CallMeterStore], env: {} });
    worker = handle;
    for (const f of followed.values()) [f.root, f.rootAt] = [undefined, -Infinity]; // a new thread knows no pane yet
    // It may hold rows of ferrets removed while none ran: it is told which exist.
    void ports.all().then(
      ferrets => post({ t: 'known', ferrets }),
      () => undefined,
    );
    handle.onMessage(raw => {
      const m = raw as FromMeter;
      if (m.t === 'rows') {
        asking.get(m.req)?.(m.rows);
        asking.delete(m.req);
      } else if (m.t === 'ticked') ticking = 0;
      else if (ports.clock.nowMs() - loggedAt > LOG_EVERY_MS) {
        loggedAt = ports.clock.nowMs();
        ports.warn(`the call meter turned away ${m.n} calls or rows at its limits`);
      }
    });
    handle.onExit(() => lost(handle));
  };
  /** Hands over the pane's process when it changed; asked at most once a minute per ferret. */
  const rootOf = async (ferret: string, f: Followed): Promise<void> => {
    const now = ports.clock.nowMs();
    if (now - f.rootAt < ROOT_MS) return;
    f.rootAt = now;
    const text = await ports.identity(ferret).catch(() => undefined);
    if (text === f.root) return;
    f.root = text;
    const root = parseProcessIdentity(text);
    post({ t: 'root', ferret, ...(root === undefined ? {} : { pid: root.pid, start: root.start }) });
  };
  const hear = async (ferret: string, f: Followed, feed: TailFeed): Promise<void> => {
    try {
      for await (const event of feed.subscribe(ferret as FerretId, 'end', {
        signal: f.abort.signal,
        toolResultBodies: true,
      })) {
        if (event.type !== 'record') continue;
        const { kind, tool, source, text, at } = event.record;
        if (tool === undefined || (kind !== 'tool-call' && kind !== 'tool-result')) continue;
        const { id, name } = tool;
        const when = at === undefined ? ports.clock.nowMs() : epochMs(at);
        if (kind === 'tool-result') {
          const codex = f.shells.get(id);
          if (codex === undefined) continue;
          f.shells.delete(id);
          const bg = codex && SESSION_ANSWER.test(text?.slice(0, ANSWER_HEAD) ?? '');
          f.chain = f.chain.then(() => post({ t: 'end', ferret, id, at: when, bg }));
          continue;
        }
        if (!SHELLS.has(name) || source?.identity === undefined) continue;
        if (f.shells.size >= LIMITS.openCalls) continue;
        f.shells.set(id, name !== 'Bash');
        // The only thing read of the call's text: a key, never inside a quoted string, says it asked for the background.
        const bg = text?.includes('"run_in_background":true') === true;
        const place = { file: source.identity, offset: source.offset };
        f.chain = f.chain.then(async () => {
          await rootOf(ferret, f);
          post({ t: 'start', ferret, id, ...place, at: when, bg });
        });
      }
    } catch {
      // the feed ended or refused: `adopt` follows the ferret again if it is still live
    }
    if (followed.get(ferret) === f) followed.delete(ferret);
  };
  const follow = (ferret: string): void => {
    const feed = ports.feed();
    if (down || feed === undefined || followed.has(ferret) || followed.size >= LIMITS.ferrets) return;
    const f = {
      abort: new AbortController(),
      chain: Promise.resolve(),
      shells: new Map<string, boolean>(),
      rootAt: -Infinity,
      root: undefined,
    };
    followed.set(ferret, f);
    void hear(ferret, f, feed);
  };
  /** One tick at a time: a worker that has not answered one in 60 s is hung, and is ended. */
  cancels.push(
    ports.clock.every(milliseconds(1_000), () => {
      const now = ports.clock.nowMs();
      if (worker === undefined) return;
      if (ticking === 0) {
        ticking = now;
        post({ t: 'tick', shed: ports.shed() });
      } else if (now - ticking > HUNG_MS) {
        void worker.terminate();
        lost(worker);
      }
    }),
  );
  let begun = false;
  return {
    async rows(ferret, file) {
      if (worker === undefined) return [];
      const req = next++;
      const answered = new Promise<readonly CallMeterRow[]>(resolve => asking.set(req, resolve));
      const cancel = ports.clock.after(milliseconds(ASK_DEADLINE_MS), () => asking.get(req)?.([]));
      post({ t: 'rows', req, ferret, file });
      return await answered.finally(() => {
        cancel();
        asking.delete(req);
      });
    },
    ended(ferret, gone) {
      unfollow(ferret);
      post({ t: 'ended', ferret, gone });
    },
    async adopt() {
      // The thread starts at the first look at who is live, a few seconds after boot, never inside the build.
      if (!begun) {
        begun = true;
        start();
      }
      const live = new Set(await ports.live().catch(() => []));
      for (const ferret of [...followed.keys()]) if (!live.has(ferret)) this.ended(ferret, false);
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

/** Puts the call meter on the daemon's ports (Linux only: elsewhere nothing is measured and the port is absent). */
export function startCallMeter(
  kernel: KernelPorts,
  ferrets: FerretsApi,
  warn: (sentence: string) => void,
  platform: string,
): CallMeterClient | undefined {
  if (platform !== 'linux') return undefined;
  const client = callMeterClient({
    workers: kernel.workers,
    clock: kernel.clock,
    feed: () => ferrets.tailFeed,
    identity: async ferret => await (await ferrets.harness?.(ferret as FerretId))?.processIdentity?.(),
    shed: () => kernel.loop.machineHold?.()?.shedOptional === true,
    live: async () => (await ferrets.list({ live: true })).map(f => f.id),
    all: async () => (await ferrets.list()).map(f => f.id),
    warn,
  });
  const cancel = kernel.clock.every(milliseconds(ADOPT_EVERY_MS), () => void client.adopt());
  kernel.clock.after(milliseconds(5_000), () => void client.adopt());
  kernel.lifecycle.onStop(() => {
    cancel();
    client.close();
  });
  return client;
}
