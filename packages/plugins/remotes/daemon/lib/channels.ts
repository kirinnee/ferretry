import type { Clock, Log } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import {
  type ChannelKind,
  chunksOf,
  FrameLink,
  LAUNCH_MAX_CHARS,
  MAX_CHANNELS,
  type HostFrame,
  isDeviceIdShaped,
  type RemoteEnd,
  type RemoteMachineState,
  type RemoteOpenOptions,
  type RemoteOpen,
  type RemoteProcess,
  type WorkerFrame,
  WorkerFrameSchema,
} from '../../contract/index.ts';
import type { LiveWorker, WorkerRegistry } from './registry.ts';

/** How long a worker has to answer an `open` (it only has to accept or refuse: what it starts reports for itself). */
export const OPEN_DEADLINE_MS = 10_000;
/** The names of workers once seen, kept so a machine that dropped reads "offline", not "unknown". Bounded. */
const SEEN_MAX = 256;

interface Pending {
  readonly done: (answer: RemoteOpen) => void;
  readonly cancel: () => void;
}
interface Live {
  readonly output: ReadableStreamDefaultController<Uint8Array>;
  readonly ended: (end: RemoteEnd) => void;
  closing: boolean;
  discard: boolean;
  sensitive: boolean;
}

/**
 * One worker's channels, over the frames of its link. A channel's end is told once and everything waiting on it settles:
 * the far end stopping it, or the link going (a drop, a revoke, a newer link), which says whose machine it was.
 */
class LinkChannels {
  readonly #frames: FrameLink<WorkerFrame, HostFrame>;
  readonly #pending = new Map<number, Pending>();
  readonly #live = new Map<number, Live>();
  readonly #processes = new Map<number, RemoteProcess>();
  #next = 1;
  #over = false;

  constructor(
    readonly worker: LiveWorker,
    private readonly clock: Pick<Clock, 'after'>,
    private readonly log: Log,
    onOver: () => void,
  ) {
    this.#frames = new FrameLink<WorkerFrame, HostFrame>(worker.lane('processes'), WorkerFrameSchema);
    this.#frames.onFrame(frame => this.#hear(frame));
    this.#frames.onEnd(why => {
      this.#over = true;
      onOver();
      const gone = `The link to "${worker.name}" ended: ${why}`;
      for (const [ch, entry] of [...this.#pending]) {
        entry.cancel();
        this.#pending.delete(ch);
        entry.done({ ok: false, sentence: gone });
      }
      for (const [ch, entry] of [...this.#live])
        this.#finish(ch, entry, { code: null, sentence: gone, linkLost: true });
      // A fault (a frame the link could not read, a stalled reader) also ends the session; a close that already ended it is a no-op.
      worker.end({ code: 4400, reason: why.slice(0, 200) });
    });
  }

  get count(): number {
    return this.#live.size;
  }

  async open(
    kind: ChannelKind,
    launch: string,
    before?: RemoteOpenOptions['before'],
    valid?: () => boolean,
    started?: RemoteOpenOptions['started'],
    sensitive = false,
  ): Promise<RemoteOpen> {
    const name = this.worker.name;
    if (!this.worker.capabilities.includes(kind))
      return {
        ok: false,
        sentence: `The machine "${name}" does not offer ${kind}. Start its worker with --offer ${kind}.`,
      };
    if (this.count >= MAX_CHANNELS)
      return { ok: false, sentence: `The machine "${name}" is already running as many ${kind}s as it may.` };
    if (launch.length > LAUNCH_MAX_CHARS)
      return { ok: false, sentence: `The ${kind} launch for "${name}" is larger than the link allows.` };
    try {
      if (before !== undefined) await before(this.worker.id);
    } catch {
      return {
        ok: false,
        sentence: `Nothing was sent to "${name}": the record of what would be sent could not be written.`,
      };
    }
    if (valid?.() === false)
      return {
        ok: false,
        sentence: 'The browser proxy choice changed; start the browser again from Settings › Proxies.',
      };
    if (this.#over) return { ok: false, sentence: `The machine "${name}" is offline.` };
    if (sensitive && this.#frames.bufferedBytes !== 0 && !(await this.#waitEmpty()))
      return { ok: false, sentence: 'The worker link is busy; no proxy sign-in was sent. Try again in a few seconds.' };
    const ch = this.#next++;
    const channel = this.#adopt(ch);
    this.#live.get(ch)!.sensitive = sensitive;
    try {
      started?.(channel);
    } catch {
      this.#finish(ch, this.#live.get(ch)!, { code: null, sentence: 'The launch could not be tracked safely.' });
      return { ok: false, sentence: 'The browser launch could not be tracked safely.' };
    }
    return await new Promise<RemoteOpen>(resolve => {
      const cancel = this.clock.after(milliseconds(OPEN_DEADLINE_MS), () => {
        const live = this.#live.get(ch);
        if (live !== undefined) live.discard = true;
        this.#pending.delete(ch);
        channel.close();
        resolve({ ok: false, sentence: `The machine "${name}" did not answer in time.` });
      });
      this.#pending.set(ch, { done: resolve, cancel });
      const frame: HostFrame = { t: 'open', ch, kind, launch };
      if (
        !this.#over &&
        (sensitive ? this.#frames.sendNow(frame, () => valid?.() !== false) : this.#frames.send(frame))
      )
        return;
      cancel();
      this.#pending.delete(ch);
      this.#finish(ch, this.#live.get(ch)!, { code: null, sentence: 'The machine is offline.' });
      resolve({ ok: false, sentence: `The machine "${name}" is offline.` });
    });
  }

  async #waitEmpty(): Promise<boolean> {
    for (let attempt = 0; attempt < 120; ++attempt) {
      if (this.#over) return false;
      if (this.#frames.bufferedBytes === 0) return true;
      await new Promise<void>(resolve => this.clock.after(milliseconds(25), resolve));
    }
    return false;
  }

  #hear(frame: WorkerFrame): void {
    // An opened answer proves that the complete launch has left our buffers. Later CDP traffic is ordinary.
    const received = this.#live.get(frame.ch);
    if (frame.t === 'opened' && received !== undefined) received.sensitive = false;
    const pending = this.#pending.get(frame.ch);
    if (frame.t === 'opened' || frame.t === 'refused') {
      if (pending === undefined) {
        const live = this.#live.get(frame.ch);
        if (frame.t === 'refused' && live !== undefined)
          this.#finish(frame.ch, live, { code: null, sentence: frame.sentence });
        return;
      }
      pending.cancel();
      this.#pending.delete(frame.ch);
      if (frame.t === 'refused') {
        const live = this.#live.get(frame.ch);
        if (live !== undefined) this.#finish(frame.ch, live, { code: null, sentence: frame.sentence });
        pending.done({ ok: false, sentence: frame.sentence });
      } else pending.done({ ok: true, process: this.#adopt(frame.ch) });
      return;
    }
    if (pending !== undefined) {
      // An end before the open was answered is a refusal in the worker's own words.
      if (frame.t !== 'ended') return;
      pending.cancel();
      this.#pending.delete(frame.ch);
      const live = this.#live.get(frame.ch);
      if (live !== undefined)
        this.#finish(frame.ch, live, {
          code: frame.code,
          sentence: frame.sentence ?? 'The process ended before answering.',
        });
      pending.done({ ok: false, sentence: frame.sentence ?? `The machine "${this.worker.name}" could not start it.` });
      return;
    }
    const live = this.#live.get(frame.ch);
    if (live === undefined) return; // late: a channel this side already closed
    if (frame.t === 'data') {
      if (!live.discard) live.output.enqueue(new TextEncoder().encode(frame.text));
    } else
      this.#finish(frame.ch, live, {
        code: frame.code,
        sentence: frame.sentence ?? `The process on "${this.worker.name}" ended.`,
      });
  }

  #adopt(ch: number): RemoteProcess {
    const existing = this.#processes.get(ch);
    if (existing !== undefined) return existing;
    let output!: ReadableStreamDefaultController<Uint8Array>;
    let ended!: (end: RemoteEnd) => void;
    const stream = new ReadableStream<Uint8Array>({
      start: controller => {
        output = controller;
      },
    });
    const settled = new Promise<RemoteEnd>(resolve => {
      ended = resolve;
    });
    this.#live.set(ch, { output, ended, closing: false, discard: false, sensitive: false });
    const remote: RemoteProcess = {
      output: stream,
      ended: settled,
      write: text => {
        if (!this.#live.has(ch)) return;
        for (const chunk of chunksOf(text)) this.#frames.send({ t: 'data', ch, text: chunk });
      },
      close: () => {
        const live = this.#live.get(ch);
        if (live !== undefined && !live.closing) {
          live.closing = true;
          live.discard = true;
          if (live.sensitive && this.#frames.bufferedBytes !== 0) {
            this.#frames.close();
            return;
          }
          this.#frames.send({ t: 'close', ch });
        }
      },
    };
    this.#processes.set(ch, remote);
    return remote;
  }

  #finish(ch: number, live: Live, end: RemoteEnd): void {
    if (live === undefined || this.#live.get(ch) !== live) return;
    this.#live.delete(ch);
    this.#processes.delete(ch);
    try {
      live.output.close();
    } catch {
      // Already closed: the stream ended first, which is the outcome wanted.
    }
    live.ended(end);
    this.log.info('a remote process ended', { worker: this.worker.id, channel: ch });
  }
}

/**
 * The seam other plugins reach worker machines through (the process half of `RemotesApi`): the live links by name, and what was once seen. A
 * name is what the worker CALLS itself, so two live links with one name are refused rather than guessed between, and a
 * launch for a machine that is not linked is refused and never run anywhere else.
 */
export class RemoteChannels {
  readonly #links = new Map<string, LinkChannels>();
  readonly #seen = new Set<string>();

  constructor(
    registry: WorkerRegistry,
    private readonly clock: Pick<Clock, 'after'>,
    private readonly log: Log,
  ) {
    registry.onLinked(worker => {
      if (this.#seen.size >= SEEN_MAX && !this.#seen.has(worker.name)) {
        const oldest = this.#seen.values().next().value;
        if (oldest !== undefined) this.#seen.delete(oldest);
      }
      // An id-shaped name is never admitted (the hello refuses it), and is not remembered as a name here either.
      if (!isDeviceIdShaped(worker.name)) this.#seen.add(worker.name);
      this.#seen.add(worker.id);
      const link: LinkChannels = new LinkChannels(worker, this.clock, this.log, () => {
        // Only this link's own entry: a newer link of the same worker is already there.
        if (this.#links.get(worker.id) === link) this.#links.delete(worker.id);
      });
      this.#links.set(worker.id, link);
    });
  }

  state(machine: string): RemoteMachineState {
    if (this.#named(machine).length > 0) return 'online';
    return this.#seen.has(machine) ? 'offline' : 'unknown';
  }

  async open(machine: string, kind: ChannelKind, launch: string, options: RemoteOpenOptions = {}): Promise<RemoteOpen> {
    const named = options.byId === true ? this.#withId(machine) : this.#named(machine);
    const [only] = named;
    if (only === undefined)
      return {
        ok: false,
        sentence:
          options.byId === true && this.#named(machine).length > 0
            ? `"${machine}" is a worker's name, and a name is only what that worker calls itself. A proxy sign-in is sent only to a worker named by its device id: set machine: to the id shown in Settings › Machines.`
            : `The machine "${machine}" is not linked right now.`,
      };
    if (named.length > 1)
      return {
        ok: false,
        sentence: `Two workers call themselves "${machine}". Rename one (FYW_NAME), then try again.`,
      };
    return await only.open(kind, launch, options.before, options.valid, options.started, options.byId === true);
  }

  /** The links whose device id is exactly `machine`. */
  #withId(machine: string): LinkChannels[] {
    return [...this.#links.values()].filter(link => link.worker.id === machine);
  }

  /**
   * The links a machine reference names. A reference shaped like a device id names a worker by THAT id and never by a name: a
   * worker's name is a word it chose, and one that chose another worker's id must not receive that worker's launches.
   */
  #named(machine: string): LinkChannels[] {
    if (isDeviceIdShaped(machine)) return this.#withId(machine);
    return [...this.#links.values()].filter(link => link.worker.id === machine || link.worker.name === machine);
  }
}
