/**
 * The daemon's end of the call meter (docs/call-meter.md): it hears a ferret's tail feed and hands the worker ids, places,
 * instants and one word for each SHELL tool call and result (the call's TEXT is dropped here and never read; Claude's own
 * `startedAt` time rides on the result), ticks it every second, one tick at a time, and asks it for rows. A worker that
 * dies or hangs (a tick unanswered for 60 s) restarts after 1, 5 and 25 minutes, then not until the next daemon start.
 */
import type { FerretsApi, TailFeed } from '@ferretry/core-ferrets/contract';
import type { Cancel, Clock, FerretId, KernelPorts, WorkerHandle, WorkersPort } from '@ferretry/kernel/contract';
import { epochMs, milliseconds } from '@ferretry/std';
import { type CallMeterApi, type CallMeterRow, CallMeterStore } from '../../../contract/call-meter.ts';
import { LIMITS } from '../../lib/call-meter/meter.ts';
import type { Mode } from '../../lib/call-meter/rule.ts';
import type { FromMeter, ToMeter } from './wire.ts';

/** The worker program, a module of this package: a compiled binary embeds it and resolves it by its file stem. */
export const CALL_METER_WORKER_URL = new URL('../../worker/call-meter.worker.ts', import.meta.url);

const RESTART_AFTER_MS = [60_000, 5 * 60_000, 25 * 60_000] as const;
const ROOT_MS = 30_000;
const ASK_DEADLINE_MS = 5_000;
const HUNG_MS = 60_000;
const LOG_EVERY_MS = 3_600_000;
const ADOPT_EVERY_MS = 30_000;
/** A start heard later than this after its own time is a replay (a tail that started over): it is dropped. */
const LATE_MS = 3_000;
const CODEX_SHELLS = new Set(['exec_command', 'shell', 'shell_command', 'local_shell']);
/** How a shell tool's command is found, by the tool's name (compared and dropped): Claude's Bash (its own record says when the command began), Codex's tools that hand a long command back, Codex's `exec` (a script of commands). Anything else has no row. */
const modeOf = (name: string): Mode | undefined =>
  name === 'Bash' ? 'stamped' : name === 'exec' ? 'script' : CODEX_SHELLS.has(name) ? 'codex' : undefined;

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
  /** The ferrets that are not stopped. */
  readonly live: () => Promise<readonly string[]>;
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
  /** The shell calls whose result is still to come, oldest first, and when each began. */
  readonly shells: Map<string, number>;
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
  const warnHourly = (sentence: string): void => {
    if (ports.clock.nowMs() - loggedAt <= LOG_EVERY_MS) return;
    loggedAt = ports.clock.nowMs();
    ports.warn(sentence);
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
    handle.onMessage(raw => {
      const m = raw as FromMeter;
      if (m.t === 'rows') {
        asking.get(m.req)?.(m.rows);
        asking.delete(m.req);
      } else if (m.t === 'ticked') ticking = 0;
      else warnHourly(`the call meter turned away ${m.n} calls or rows at its limits`);
    });
    handle.onExit(() => lost(handle));
  };
  /** Hands over the pane's process when it changed; asked at most every 30 s per ferret. */
  const rootOf = async (ferret: string, f: Followed): Promise<void> => {
    const now = ports.clock.nowMs();
    if (now - f.rootAt < ROOT_MS) return;
    f.rootAt = now;
    const text = await ports.identity(ferret).catch(() => undefined);
    if (f.abort.signal.aborted) return; // removed meanwhile: the worker is told nothing of it
    if (text === f.root) return;
    f.root = text;
    f.shells.clear(); // a relaunch: a call of the old process gets no result
    const root = parseProcessIdentity(text);
    post({ t: 'root', ferret, ...(root === undefined ? {} : { pid: root.pid, start: root.start }) });
  };
  const hear = async (ferret: string, f: Followed, feed: TailFeed): Promise<void> => {
    try {
      for await (const event of feed.subscribe(ferret as FerretId, 'end', { signal: f.abort.signal })) {
        if (event.type !== 'record') continue;
        const { kind, tool, source, at, startedAt } = event.record;
        if (tool === undefined || (kind !== 'tool-call' && kind !== 'tool-result')) continue;
        const { id, name } = tool;
        const when = at === undefined ? ports.clock.nowMs() : epochMs(at);
        if (kind === 'tool-result') {
          if (f.shells.delete(id))
            post({
              t: 'end',
              ferret,
              id,
              at: when,
              ...(startedAt === undefined ? {} : { startedAt: epochMs(startedAt) }),
            });
          continue;
        }
        const mode = modeOf(name);
        const now = ports.clock.nowMs();
        if (mode === undefined || source?.identity === undefined || now - when > LATE_MS) continue;
        await rootOf(ferret, f); // before the call is kept: a relaunch drops the old process's calls
        if (f.abort.signal.aborted) return; // removed while the pane's identity was asked
        // A call with no result leaves after six hours or at a relaunch; when the table is full the oldest goes, said once an hour.
        for (const [old, began] of f.shells) {
          const stale = now - began > LIMITS.followMs;
          if (!stale && f.shells.size < LIMITS.openCalls) break;
          f.shells.delete(old);
          if (!stale) warnHourly(`the call meter forgot its oldest open shell call: ${LIMITS.openCalls} were open`);
        }
        f.shells.set(id, now);
        const place = { file: source.identity, offset: source.offset };
        post({ t: 'start', ferret, id, ...place, at: when, mode });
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
      shells: new Map<string, number>(),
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
