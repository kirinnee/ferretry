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
  readonly epoch: number;
  readonly proxy: boolean;
  readonly inherited: boolean;
}
interface Live {
  readonly output: ReadableStreamDefaultController<Uint8Array>;
  readonly ended: (end: RemoteEnd) => void;
}

/**
 * One worker's channels, over the frames of its link. A channel's end is told once and everything waiting on it settles:
 * the far end stopping it, or the link going (a drop, a revoke, a newer link), which says whose machine it was.
 */
class LinkChannels {
  readonly #frames: FrameLink<WorkerFrame, HostFrame>;
  readonly #pending = new Map<number, Pending>();
  readonly #live = new Map<number, Live>();
  #next = 1;
  #over = false;
  #epoch = 0;
  #policyReady: number | undefined;
  readonly #policies = new Map<number, { ended: Promise<void>; done: () => void }>();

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
      this.#policyReady = undefined;
      for (const policy of this.#policies.values()) policy.done();
      this.#policies.clear();
      onOver();
      const gone = `The link to "${worker.name}" ended: ${why}`;
      for (const [ch, entry] of [...this.#pending]) {
        entry.cancel();
        this.#pending.delete(ch);
        entry.done({ ok: false, sentence: gone });
      }
      for (const [ch, entry] of [...this.#live]) this.#finish(ch, entry, { code: null, sentence: gone });
      // A fault (a frame the link could not read, a stalled reader) also ends the session; a close that already ended it is a no-op.
      worker.end({ code: 4400, reason: why.slice(0, 200) });
    });
  }

  get count(): number {
    return this.#pending.size + this.#live.size;
  }

  async retireProxy(): Promise<void> {
    this.#epoch += 1;
    this.#policyReady = undefined;
    const policies = [...this.#policies];
    for (const [ch] of policies) this.#frames.send({ t: 'close', ch });
    const cancel = this.clock.after(milliseconds(OPEN_DEADLINE_MS), () =>
      this.worker.end({ code: 4400, reason: 'The worker did not acknowledge retirement of its proxy policy.' }),
    );
    try {
      await Promise.all(policies.map(([, policy]) => policy.ended));
    } finally {
      cancel();
    }
  }

  async open(
    kind: ChannelKind,
    launch: string,
    before?: RemoteOpenOptions['before'],
    current?: RemoteOpenOptions['current'],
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
    const epoch = this.#epoch;
    const inherited = kind === 'browser' && inheritsProxy(launch);
    if (kind === 'proxy' && this.worker.proxyGuard !== 2)
      return { ok: false, sentence: `Update this worker ("${name}") before sharing the machine proxy sign-in.` };
    const ready = () =>
      !this.#over &&
      (!inherited || (this.worker.proxyGuard === 2 && this.#policyReady !== undefined && this.#epoch === epoch));
    if (inherited && this.worker.proxyGuard !== 2)
      return {
        ok: false,
        sentence: `Update this worker ("${name}") before starting an inherited browser. Its own proxy or explicit direct choice can still be used.`,
      };
    if (!ready())
      return {
        ok: false,
        sentence: `This link has not delivered and acknowledged its current machine proxy policy. Retry after the worker receives it.`,
      };
    try {
      if (before !== undefined) await before(this.worker.id);
      if (this.#over) return { ok: false, sentence: `The machine "${name}" is offline.` };
      if (!ready() || (kind === 'proxy' && epoch !== this.#epoch))
        return {
          ok: false,
          sentence:
            'The machine proxy policy changed while this launch was waiting. Retry after its current acknowledgment.',
        };
      if (current !== undefined && !current())
        return {
          ok: false,
          sentence: `Nothing was sent to "${name}": the machine proxy approval changed. Review its approval in Settings › Proxies.`,
        };
    } catch {
      return {
        ok: false,
        sentence: `Nothing was sent to "${name}": the record of what would be sent could not be written.`,
      };
    }
    const ch = this.#next++;
    if (kind === 'proxy') {
      let done!: () => void;
      const ended = new Promise<void>(resolve => {
        done = resolve;
      });
      this.#policies.set(ch, { ended, done });
    }
    return await new Promise<RemoteOpen>(resolve => {
      const cancel = this.clock.after(milliseconds(OPEN_DEADLINE_MS), () => {
        this.#pending.delete(ch);
        this.#frames.send({ t: 'close', ch });
        if (kind === 'proxy')
          this.worker.end({ code: 4400, reason: 'The worker did not acknowledge its current proxy policy.' });
        resolve({ ok: false, sentence: `The machine "${name}" did not answer in time.` });
      });
      this.#pending.set(ch, { done: resolve, cancel, epoch, proxy: kind === 'proxy', inherited });
      if (!this.#over && this.#frames.send({ t: 'open', ch, kind, launch })) return;
      cancel();
      this.#pending.delete(ch);
      resolve({ ok: false, sentence: `The machine "${name}" is offline.` });
    });
  }

  #hear(frame: WorkerFrame): void {
    if (frame.t === 'ended' || frame.t === 'refused') {
      if (this.#policyReady === frame.ch) this.#policyReady = undefined;
      this.#policies.get(frame.ch)?.done();
      this.#policies.delete(frame.ch);
    }
    const pending = this.#pending.get(frame.ch);
    if (frame.t === 'opened' || frame.t === 'refused') {
      if (pending === undefined) return;
      pending.cancel();
      this.#pending.delete(frame.ch);
      if (frame.t === 'refused') pending.done({ ok: false, sentence: frame.sentence });
      else {
        const channel = this.#adopt(frame.ch);
        if ((pending.proxy || pending.inherited) && pending.epoch !== this.#epoch) {
          channel.close();
          pending.done({
            ok: false,
            sentence: 'The machine proxy policy ended before its acknowledgment. Retry.',
          });
        } else {
          if (pending.proxy) this.#policyReady = frame.ch;
          pending.done({ ok: true, process: channel });
        }
      }
      return;
    }
    if (pending !== undefined) {
      // An end before the open was answered is a refusal in the worker's own words.
      if (frame.t !== 'ended') return;
      pending.cancel();
      this.#pending.delete(frame.ch);
      pending.done({ ok: false, sentence: frame.sentence ?? `The machine "${this.worker.name}" could not start it.` });
      return;
    }
    const live = this.#live.get(frame.ch);
    if (live === undefined) return; // late: a channel this side already closed
    if (frame.t === 'data') live.output.enqueue(new TextEncoder().encode(frame.text));
    else
      this.#finish(frame.ch, live, {
        code: frame.code,
        sentence: frame.sentence ?? `The process on "${this.worker.name}" ended.`,
      });
  }

  #adopt(ch: number): RemoteProcess {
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
    this.#live.set(ch, { output, ended });
    return {
      output: stream,
      ended: settled,
      write: text => {
        if (!this.#live.has(ch)) return;
        for (const chunk of chunksOf(text)) this.#frames.send({ t: 'data', ch, text: chunk });
      },
      close: () => {
        if (this.#live.has(ch)) this.#frames.send({ t: 'close', ch });
      },
    };
  }

  #finish(ch: number, live: Live, end: RemoteEnd): void {
    if (this.#live.get(ch) !== live) return;
    this.#live.delete(ch);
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
    const current = () =>
      this.#links.get(only.worker.id) === only &&
      (options.linkToken === undefined || options.linkToken === only.worker) &&
      (options.current?.() ?? true);
    if (!current()) return { ok: false, sentence: 'The worker link changed. Wait for its current policy, then retry.' };
    return await only.open(kind, launch, options.before, current);
  }

  async retireProxy(worker: string, linkToken?: object): Promise<void> {
    const link = this.#links.get(worker);
    if (link === undefined || (linkToken !== undefined && link.worker !== linkToken)) return;
    await link.retireProxy();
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

/** A more specific proxy choice is independent of the machine policy. Malformed launches remain guarded. */
function inheritsProxy(launch: string): boolean {
  try {
    const body: unknown = JSON.parse(launch);
    return typeof body !== 'object' || body === null || !('proxy' in body);
  } catch {
    return true;
  }
}
