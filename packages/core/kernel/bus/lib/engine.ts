import { milliseconds } from '@ferretry/std';
import {
  BUS_CLOSE_SENTENCES,
  BUS_LIMITS,
  HELLO_REFUSALS,
  type BusApi,
  type BusCallOptions,
  type BusCloseCode,
  type BusClosed,
  type BusEffect,
  type BusEmitter,
  type BusFence,
  type BusFenceReader,
  type BusFrame,
  type BusLimits,
  type BusPayload,
  type BusPeer,
  type BusRequestContext,
  type BusRequestId,
  type BusResult,
  type BusTransport,
  type HelloFrame,
  type HelloRefusalCode,
  type HostPrincipal,
  type HostRequestFrame,
  type HostToProcessFrame,
  type LedgeredAnswer,
  type ProcessIdentity,
  type ProcessToHostFrame,
  type RequestFrame,
  type SendableApi,
  type StreamFrom,
  type StreamListener,
  type TransportSend,
  type WelcomeFrame,
} from '../../contract/bus/index.ts';
import type { PluginId } from '../../contract/ids.ts';
import type { Cancel, Clock } from '../../contract/ports/clock.ts';
import { AnswerMemory, fail, fingerprint } from './answers.ts';
import { BeatWatch, startBeating } from './beats.ts';
import { Caps, Lanes } from './caps.ts';
import { validForwardName } from '../../contract/bus/forward-id.ts';
import { StreamFollower, StreamServer, type StreamSource } from './credit.ts';
import { parseHostFrame, parseProcessFrame } from './parse.ts';

/**
 * THE BUS ENGINE (CORE-30, docs/process-bus.md). One engine is ONE END of ONE bus: the host's or a process's. It owns
 * what both ends share (requests, answers, cancel, events, streams, caps, deadlines) and knows nothing of how bytes
 * move (`BusTransport` is a port, rule 6) or of what a method does (the owner's handlers).
 *
 * It never blocks (rule 3): every cap answers at once, every list is bounded, a transport that is `full` gets one
 * bounded outbox and then the bus is closed, never an ever-growing queue.
 *
 * REQUEST IDS ARE MATCHED BY (CALLER, PRINCIPAL, ID) EVERYWHERE below. The caller is the plugin the host asks for, or a
 * process's own owner; the principal is who the host acts for (none on a process's own request), so two principals of
 * one plugin never share an id space: an id a client chose ("1", "2", …) can neither replay nor poison another's. Over the host link (FT-4) a forwarder rewrites an id to `<its own name>/<id>` before it crosses, so the
 * key stays unique when two hosts reuse an id; the engine reads an id as opaque text and never splits it.
 */

/** A transport the engine can ask the size of a frame: the cost of a frame is known BEFORE it is sent. */
export interface SizedTransport<Out> extends BusTransport<Out> {
  /** The encoded size in bytes, or `undefined` when the frame cannot be encoded. The next `send` of it reuses the bytes. */
  measure(frame: Out): number | undefined;
}

/** What a method is, to the engine. The effect is declared once; `lane` names the concurrency lane it runs in. */
export interface EngineMethod {
  readonly effect: BusEffect;
  readonly fenced?: true;
  /** `send`, `stop`, … : a method with no lane runs in `default`. A full lane answers `busy` and delays no other lane. */
  readonly lane?: string;
  /**
   * `false`: a COMPLETED answer is never replayed to a repeat of its id (the handler runs again, so the answer is always
   * today's). A repeat that arrives while it still runs is still answered once, by that run.
   */
  readonly replay?: false;
}

/** A handler as the engine sees it (the typed `BusHandlers` are cast to this once, by whoever builds the engine). */
export type RawHandler = (
  body: BusPayload,
  context: BusRequestContext,
) => Promise<BusResult<BusPayload | LedgeredAnswer<BusPayload>>>;

/** The host's decision on a hello: its welcome, or a refusal code (the engine sends the fixed sentence). */
export type Admission =
  | { readonly ok: true; readonly welcome: WelcomeFrame }
  | { readonly ok: false; readonly code: HelloRefusalCode };

interface EngineHooks {
  /** Host: the process said it is broken and wants a restart (it counts as a crash). The bus is closed after. */
  readonly onUnwell?: (sentence: string) => void;
  /** Process: the host asked it to drain; finish in-flight work, and `drained` is sent by itself when the last ends. */
  readonly onDrain?: () => void;
  /**
   * Process: runs once the last in-flight request has ended and BEFORE `drained` is sent, so what a program saves is saved while
   * the host is still waiting (the host kills the process after `drained`). A failure changes nothing: `drained` is sent anyway.
   */
  readonly beforeDrained?: () => Promise<void>;
  /** Host: the welcome has been sent (so a request made from here reaches a process that has been told it is welcome). */
  readonly onAdmitted?: () => void;
}

export interface EngineOptions {
  readonly side: 'host' | 'process';
  readonly transport: SizedTransport<HostToProcessFrame> | SizedTransport<ProcessToHostFrame>;
  readonly clock: Clock;
  /**
   * Host: judges a hello. It may answer later (a link asks Gate who the host is): frames that arrive meanwhile are held, up to
   * {@link ADMIT_HELD_FRAMES}, and read in order once it answers; one that never answers ends at the hello deadline.
   */
  readonly admit?: (hello: HelloFrame) => Admission | Promise<Admission>;
  /** Process: sent at `start`. */
  readonly hello?: HelloFrame;
  readonly methods?: Readonly<Record<string, EngineMethod>>;
  readonly handlers?: Readonly<Record<string, RawHandler>>;
  readonly sources?: Readonly<Record<string, StreamSource>>;
  /** Concurrency per lane; a lane not named gets the whole bus's `maxInFlight`. */
  readonly lanes?: Readonly<Record<string, number>>;
  /** Host: the owner's port that says what a target's launch generation is now. */
  readonly fences?: BusFenceReader;
  readonly limits?: BusLimits;
  readonly hooks?: EngineHooks;
}

/** How many frames one bus holds while a hello is still being judged; past it the peer is not waiting for the answer. */
export const ADMIT_HELD_FRAMES = 64;
/** The most the frames held in that wait may weigh together (as the transport measures them): whichever of the two bounds is reached first ends it. */
export const ADMIT_HELD_BYTES = 1024 * 1024;

type Phase = 'hello' | 'ready' | 'draining' | 'closed';
type Answer = BusResult<BusPayload>;

interface Parts {
  readonly limits: BusLimits;
  readonly inCaps: Caps;
  readonly outCaps: Caps;
  readonly lanes: Lanes;
  readonly answers: AnswerMemory;
  readonly server: StreamServer;
  readonly follower: StreamFollower;
}

interface Waiting {
  readonly caller: PluginId;
  readonly method: string;
  readonly body: BusPayload;
  readonly fence: BusFence | undefined;
  readonly promise: Promise<Answer>;
  readonly settle: (answer: Answer) => void;
}

interface Running {
  readonly caller: PluginId;
  readonly principal: HostPrincipal | undefined;
  /** The answer memory's scope: caller and principal together. */
  readonly scope: string;
  readonly id: string;
  readonly lane: string;
  readonly controller: AbortController;
  readonly stopTimer: Cancel;
}

/** The held-frame bound: past it the other side is not reading at all, and the bus is closed. */
const OUTBOX_MAX = 256;
/** The same bound in bytes (8 MiB: eight maximum frames), because 256 frames of 1 MiB would be 256 MiB per bus. */
const OUTBOX_MAX_BYTES = 8 * 1024 * 1024;
/** One answer is kept for a repeat only up to this many bytes (a repeat of a bigger one simply runs again). */
const MAX_KEPT_ANSWER_BYTES = 64 * 1024;
const MAX_KEPT_BYTES_PER_CALLER = 1024 * 1024;

/** The one id a principal names, whichever kind it is: the owner names none. */
const principalId = (principal: HostPrincipal): string => {
  switch (principal.kind) {
    case 'owner':
      return '';
    case 'device':
      return principal.deviceId;
    case 'agent':
      return principal.ferretId;
    case 'host':
      return principal.hostId;
  }
};

/** Who the host acts for, as text: the kind and the id it names. A process's own request has none (empty). */
const principalKey = (principal: HostPrincipal | undefined): string =>
  principal === undefined ? '' : `${principal.kind}\u0001${principalId(principal)}`;

/** The answer memory's scope: one id space per caller AND principal. */
const scopeOf = (caller: string, principal: HostPrincipal | undefined): string =>
  `${caller}\u0000${principalKey(principal)}`;

const keyOf = (caller: string, principal: HostPrincipal | undefined, id: string): string =>
  `${scopeOf(caller, principal)}\u0000${id}`;

export class BusEngine {
  readonly side: 'host' | 'process';
  private readonly transport: SizedTransport<BusFrame>;
  private readonly clock: Clock;
  private readonly options: EngineOptions;
  private parts: Parts;
  private phase: Phase = 'hello';
  /** Frames that arrived while the hello was being judged (`undefined`: nothing is being judged). */
  private admitting: unknown[] | undefined;
  private admittingBytes = 0;
  /** Process: `drained` is sent once. */
  private drainedSent = false;
  private peerIdentity: ProcessIdentity | undefined;
  private readonly outbox: BusFrame[] = [];
  private outboxBytes = 0;
  private readonly waiting = new Map<string, Waiting>();
  private readonly running = new Map<string, Running>();
  private readonly listeners = new Map<string, Set<(body: BusPayload) => void>>();
  private readonly closedListeners = new Set<(closed: BusClosed) => void>();
  private readonly stopTransport: Cancel[] = [];
  private stops: Cancel[] = [];
  private watch: BeatWatch | undefined;
  private drainSettle: ((outcome: 'drained' | 'timeout') => void) | undefined;
  private welcomed: ((welcome: WelcomeFrame | undefined) => void) | undefined;
  /** Process side: resolves with the host's welcome, or `undefined` if the bus ended before it. */
  readonly ready: Promise<WelcomeFrame | undefined>;

  constructor(options: EngineOptions) {
    this.options = options;
    this.side = options.side;
    this.transport = options.transport as SizedTransport<BusFrame>;
    this.clock = options.clock;
    this.parts = this.build(options.limits ?? BUS_LIMITS);
    this.ready = new Promise(resolve => {
      this.welcomed = resolve;
    });
    this.stopTransport.push(
      this.transport.onFrame(raw => this.onFrame(raw)),
      this.transport.onDrain(() => this.flush()),
      this.transport.onClosed(closed => this.teardown(closed)),
    );
  }

  /** The process the host is talking to, once its hello was admitted. */
  get identity(): ProcessIdentity | undefined {
    return this.peerIdentity;
  }

  get state(): Phase {
    return this.phase;
  }

  /** Process: say hello. Host: start the clock on the hello (`helloMs`). */
  start(): void {
    if (this.side === 'process') {
      if (this.options.hello !== undefined) this.emit(this.options.hello, 'hold');
      return;
    }
    this.stops.push(this.clock.after(milliseconds(this.parts.limits.helloMs), () => this.shut('missed-beats')));
  }

  onClosed(listener: (closed: BusClosed) => void): Cancel {
    this.closedListeners.add(listener);
    return () => this.closedListeners.delete(listener);
  }

  /**
   * How to reach the other side as `caller`. On the host `principal` is required and is stamped on every request; a
   * process's peer carries none (and the host refuses any other caller than the process's owner).
   * `forwardName` is the trusted crossing to address when following a stream over a shared transport.
   */
  peer<Remote extends SendableApi<Remote>>(who: {
    caller: PluginId;
    principal?: HostPrincipal;
    forwardName?: string;
  }): BusPeer<Remote> {
    if (this.side === 'host' && who.principal === undefined) {
      throw new TypeError('a host peer must name the principal it acts for');
    }
    const { caller, principal, forwardName } = who;
    if (forwardName !== undefined && !validForwardName(forwardName)) {
      throw new RangeError('a forwarding name has no "/" and is 1 to 64 plain characters');
    }
    const peer: BusPeer<BusApi> = {
      call: (id, method, body, ...rest) => this.call(caller, principal, id, method, body as BusPayload, rest[0]),
      cancel: id => {
        if (this.waiting.has(keyOf(caller, principal, id))) {
          this.emit({ t: 'cancel', id, caller, ...(principal === undefined ? {} : { principal }) }, 'hold');
        }
      },
      onEvent: (topic, listener) => this.listen(topic, listener as (body: BusPayload) => void),
      open: (topic, from, listener) =>
        this.parts.follower.follow(
          caller,
          topic,
          from as StreamFrom,
          listener as StreamListener<BusPayload, BusPayload>,
          forwardName,
        ),
    };
    return peer as unknown as BusPeer<Remote>;
  }

  emitter<Own extends SendableApi<Own>>(): BusEmitter<Own> {
    const emitter: BusEmitter<BusApi> = {
      emit: (topic, body) => {
        const frame: BusFrame = { t: 'evt', topic, body: body as BusPayload };
        const size = this.transport.measure(frame);
        if (size !== undefined && size <= this.parts.limits.maxFrameBytes) this.emit(frame, 'drop');
      },
    };
    return emitter as unknown as BusEmitter<Own>;
  }

  /** Process: "restart me". Counts as a crash on the host. */
  unwell(sentence: string): void {
    this.emit({ t: 'unwell', sentence }, 'hold');
  }

  /**
   * Host: ask the process to finish and stop. `drained` when it says so; `timeout` when `drainMs` ran out. Either way
   * the bus is then closed `drained`, and the host does not count it as a crash.
   */
  drain(): Promise<'drained' | 'timeout'> {
    if (this.phase === 'closed') return Promise.resolve('timeout');
    this.phase = 'draining';
    this.emit({ t: 'drain', deadlineMs: this.parts.limits.drainMs }, 'hold');
    return new Promise(resolve => {
      const stop = this.clock.after(milliseconds(this.parts.limits.drainMs), () => settle('timeout'));
      const settle = (outcome: 'drained' | 'timeout'): void => {
        stop();
        this.drainSettle = undefined;
        resolve(outcome);
        this.shut('drained');
      };
      this.drainSettle = settle;
    });
  }

  /** Close this end now. */
  close(code: BusCloseCode = 'ended'): void {
    this.shut(code);
  }

  // ─── building and closing ─────────────────────────────────────────────────────────────────────────────────────────

  private build(limits: BusLimits): Parts {
    const link = {
      send: (frame: BusFrame, how: 'hold' | 'drop') => this.emit(frame, how),
      measure: (frame: BusFrame) => this.transport.measure(frame),
    };
    const streamCaps = new Caps(limits.maxStreams, limits.maxStreamsPerCaller);
    return {
      limits,
      inCaps: new Caps(limits.maxInFlight, limits.maxInFlightPerCaller),
      outCaps: new Caps(limits.maxInFlight, limits.maxInFlightPerCaller),
      lanes: new Lanes(this.options.lanes ?? {}, limits.maxInFlight),
      answers: new AnswerMemory(() => this.clock.nowMs(), {
        entries: limits.answerMemory,
        ttlMs: limits.answerMemoryMs,
        maxEntryBytes: MAX_KEPT_ANSWER_BYTES,
        maxBytes: MAX_KEPT_BYTES_PER_CALLER,
      }),
      server: new StreamServer(link, streamCaps, this.options.sources ?? {}, limits),
      follower: new StreamFollower(link, new Caps(limits.maxStreams, limits.maxStreamsPerCaller), limits),
    };
  }

  private shut(code: BusCloseCode): void {
    const closed: BusClosed = { code, sentence: BUS_CLOSE_SENTENCES[code] };
    this.transport.close(closed);
    this.teardown(closed);
  }

  private teardown(closed: BusClosed): void {
    if (this.phase === 'closed') return;
    this.phase = 'closed';
    for (const stop of [...this.stops, ...this.stopTransport]) stop();
    this.watch?.stop();
    for (const waiting of [...this.waiting.values()]) waiting.settle(fail('closed'));
    for (const run of [...this.running.values()]) {
      run.stopTimer();
      run.controller.abort();
    }
    this.running.clear();
    this.parts.server.closeAll();
    this.parts.follower.closeAll();
    this.outbox.length = 0;
    this.outboxBytes = 0;
    this.welcomed?.(undefined);
    this.drainSettle?.('timeout');
    this.admitting = undefined;
    this.admittingBytes = 0;
    for (const listener of this.closedListeners) listener(closed);
  }

  // ─── sending ──────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * One way out. `hold`: a frame that must arrive waits in the bounded outbox while the transport is `full` and goes
   * out in order on drain. `drop`: a frame that is only worth sending now (an event, a beat, a stream item) is not sent
   * while anything is held or the transport is full, and the caller is told.
   */
  private emit(frame: BusFrame, how: 'hold' | 'drop'): TransportSend {
    if (this.phase === 'closed') return 'closed';
    if (this.outbox.length > 0) {
      if (how === 'drop') return 'full';
      if (
        this.outbox.length >= OUTBOX_MAX ||
        this.outboxBytes + (this.transport.measure(frame) ?? 0) > OUTBOX_MAX_BYTES
      ) {
        this.shut('overflow');
        return 'closed';
      }
      this.hold(frame);
      return 'full';
    }
    const sent = this.transport.send(frame);
    if (sent === 'full' && how === 'hold') this.hold(frame);
    return sent;
  }

  private hold(frame: BusFrame): void {
    this.outbox.push(frame);
    this.outboxBytes += this.transport.measure(frame) ?? 0;
  }

  private flush(): void {
    while (this.outbox[0] !== undefined) {
      const sent = this.transport.send(this.outbox[0]);
      if (sent === 'full') return;
      const sentFrame = this.outbox.shift() as BusFrame;
      this.outboxBytes -= this.transport.measure(sentFrame) ?? 0;
    }
    this.parts.server.pumpAll();
  }

  // ─── calling the other side ───────────────────────────────────────────────────────────────────────────────────────

  private call(
    caller: PluginId,
    principal: HostPrincipal | undefined,
    id: BusRequestId,
    method: string,
    body: BusPayload,
    options: (BusCallOptions & { readonly fence?: BusFence }) | undefined,
  ): Promise<Answer> {
    const { limits, outCaps } = this.parts;
    if (this.phase === 'closed' || (this.side === 'host' && this.phase === 'draining'))
      return Promise.resolve(fail('closed'));
    const key = keyOf(caller, principal, id);
    const fence = options?.fence;
    const earlier = this.waiting.get(key);
    // The same id again while the first is unanswered: the same request shares its answer, another one is a conflict.
    if (earlier !== undefined) {
      const same = fingerprint(earlier.method, earlier.body, earlier.fence) === fingerprint(method, body, fence);
      return same ? earlier.promise : Promise.resolve(fail('conflict'));
    }
    const reader = this.options.fences;
    if (fence !== undefined && reader !== undefined && reader.current(fence.target) !== fence.generation) {
      return Promise.resolve(fail('stale-fence'));
    }
    const deadlineMs = Math.min(Math.max(1, options?.deadlineMs ?? limits.defaultDeadlineMs), limits.maxDeadlineMs);
    const frame: RequestFrame | HostRequestFrame = {
      t: 'req',
      id,
      caller,
      method,
      body,
      deadlineMs,
      ...(fence === undefined ? {} : { fence }),
      ...(principal === undefined ? {} : { principal }),
    } as RequestFrame | HostRequestFrame;
    const size = this.transport.measure(frame);
    if (size === undefined) return Promise.resolve(fail('failed'));
    if (size > limits.maxFrameBytes) return Promise.resolve(fail('too-large'));
    if (!outCaps.take(caller)) return Promise.resolve(fail('busy'));
    let settle!: (answer: Answer) => void;
    const promise = new Promise<Answer>(resolve => {
      settle = resolve;
    });
    const stopTimer = this.clock.after(milliseconds(deadlineMs), () => finish(fail('timeout')));
    const finish = (answer: Answer): void => {
      if (this.waiting.get(key)?.promise !== promise) return;
      this.waiting.delete(key);
      stopTimer();
      outCaps.release(caller);
      settle(answer);
    };
    this.waiting.set(key, { caller, method, body, fence, promise, settle: finish });
    this.emit(frame, 'hold');
    return promise;
  }

  private listen(topic: string, listener: (body: BusPayload) => void): Cancel {
    let set = this.listeners.get(topic);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(topic, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(topic);
    };
  }

  // ─── frames in ────────────────────────────────────────────────────────────────────────────────────────────────────

  private onFrame(raw: unknown): void {
    if (this.phase === 'closed') return;
    if (this.admitting !== undefined) {
      // A frame the transport cannot measure counts as the largest one it would carry.
      const weight = this.transport.measure(raw as BusFrame) ?? this.parts.limits.maxFrameBytes;
      if (this.admitting.length >= ADMIT_HELD_FRAMES || this.admittingBytes + weight > ADMIT_HELD_BYTES)
        this.shut('overflow');
      else {
        this.admitting.push(raw);
        this.admittingBytes += weight;
      }
      return;
    }
    const frame: BusFrame | undefined = this.side === 'host' ? parseProcessFrame(raw) : parseHostFrame(raw);
    if (frame === undefined) {
      this.shut('malformed');
      return;
    }
    if (this.phase === 'hello') {
      this.handshake(frame);
      return;
    }
    if (frame.t !== 'beat') this.watch?.heard();
    switch (frame.t) {
      case 'req':
        this.onRequest(frame);
        return;
      case 'res': {
        this.waiting.get(keyOf(frame.caller, frame.principal, frame.id))?.settle(frame.result);
        return;
      }
      case 'cancel':
        this.cancelled(frame.caller, frame.principal, frame.id);
        return;
      case 'evt':
        for (const listener of [...(this.listeners.get(frame.topic) ?? [])]) listener(frame.body);
        return;
      case 'stream-open':
        // Like a request: a process opens streams only as its own owner, so renaming the caller buys neither another
        // plugin's stream slots nor a `caller` a host source would trust.
        if (this.side === 'host' && frame.caller !== this.peerIdentity?.owner) {
          this.emit({ t: 'stream-end', stream: frame.stream, error: fail('not-granted').error }, 'hold');
          return;
        }
        this.parts.server.onOpen(frame);
        return;
      case 'stream-credit':
        this.parts.server.onCredit(frame.stream, frame.n);
        return;
      case 'stream-close':
        this.parts.server.onClose(frame.stream);
        return;
      case 'stream-item':
        this.parts.follower.onItem(frame.stream, frame.version, frame.body);
        return;
      case 'stream-reset':
        this.parts.follower.onReset(frame.stream, frame.version, frame.page, frame.more);
        return;
      case 'stream-end':
        this.parts.follower.onEnd(frame.stream, frame.error);
        return;
      case 'beat':
        this.watch?.beat(frame.n);
        return;
      case 'unwell':
        this.options.hooks?.onUnwell?.(frame.sentence);
        this.shut('ended');
        return;
      case 'drained':
        this.drainSettle?.('drained');
        return;
      case 'drain':
        this.drainRequested();
        return;
      default:
        // hello, welcome and refused after the handshake: nothing else may cross (docs/process-bus.md "Frames").
        this.shut('malformed');
        return;
    }
  }

  private handshake(frame: BusFrame): void {
    if (this.side === 'host') {
      if (frame.t !== 'hello') {
        this.shut('malformed');
        return;
      }
      let judged: Admission | Promise<Admission>;
      try {
        judged = this.options.admit?.(frame) ?? { ok: false as const, code: 'unknown-process' as const };
      } catch {
        // A judgment that throws is a refusal like one that rejects, never an engine left waiting in hello.
        judged = { ok: false as const, code: 'unknown-process' as const };
      }
      if (!(judged instanceof Promise)) {
        this.admitted(frame, judged);
        return;
      }
      this.admitting = [];
      void judged.then(
        admission => this.settleAdmission(frame, admission),
        () => this.settleAdmission(frame, { ok: false, code: 'unknown-process' }),
      );
      return;
    }
    if (frame.t === 'refused') {
      this.shut('refused');
      return;
    }
    if (frame.t !== 'welcome') {
      this.shut('malformed');
      return;
    }
    this.adopt(frame);
    this.stops.push(startBeating(this.clock, frame.limits, n => void this.emit({ t: 'beat', n }, 'drop')));
    this.welcomed?.(frame);
  }

  private settleAdmission(frame: HelloFrame, admission: Admission): void {
    const held = this.admitting ?? [];
    this.admitting = undefined;
    this.admittingBytes = 0;
    if (this.phase === 'closed') return;
    this.admitted(frame, admission);
    for (const raw of held) this.onFrame(raw);
  }

  private admitted(frame: HelloFrame, admission: Admission): void {
    if (!admission.ok) {
      this.emit({ t: 'refused', code: admission.code, sentence: HELLO_REFUSALS[admission.code] }, 'hold');
      this.shut('refused');
      return;
    }
    this.peerIdentity = frame.identity;
    this.adopt(admission.welcome);
    this.emit(admission.welcome, 'hold');
    this.watch = new BeatWatch(this.clock, admission.welcome.limits, () => this.shut('missed-beats'));
    this.options.hooks?.onAdmitted?.();
  }

  private adopt(welcome: WelcomeFrame): void {
    for (const stop of this.stops) stop();
    this.stops = [];
    this.parts = this.build(welcome.limits);
    this.phase = 'ready';
  }

  // ─── answering the other side ─────────────────────────────────────────────────────────────────────────────────────

  private onRequest(frame: RequestFrame | HostRequestFrame): void {
    const { caller, id } = frame;
    const principal = 'principal' in frame ? frame.principal : undefined;
    const reply = (result: Answer, replayed = false): void =>
      void this.emit(
        { t: 'res', id, caller, result, replayed, ...(principal === undefined ? {} : { principal }) },
        'hold',
      );
    // A process speaks only for its own owner; the host speaks for any plugin it asks for (it stamps the caller).
    if (this.side === 'host' && caller !== this.peerIdentity?.owner) {
      reply(fail('not-granted'));
      return;
    }
    const method = this.options.methods?.[frame.method];
    const handler = this.options.handlers?.[frame.method];
    if (method === undefined || handler === undefined) {
      reply(fail('unknown-method'));
      return;
    }
    const { answers, inCaps, lanes, limits } = this.parts;
    // Memory first: a repeat of an answered request gets the FIRST answer even if its fence has gone stale since.
    const print = fingerprint(frame.method, frame.body, frame.fence);
    const scope = scopeOf(caller, principal);
    const seen = answers.lookup(scope, id, print);
    if (seen.kind === 'conflict') {
      reply(fail('conflict'));
      return;
    }
    if (seen.kind === 'answered') {
      reply(seen.result, true);
      return;
    }
    if (seen.kind === 'running') return; // its one answer is on its way
    if (this.side === 'process' && this.phase === 'draining') {
      reply(fail('closed'));
      return;
    }
    if (method.fenced === true && frame.fence === undefined) {
      reply(fail('unfenced'));
      return;
    }
    if (frame.fence !== undefined && this.options.fences !== undefined) {
      if (this.options.fences.current(frame.fence.target) !== frame.fence.generation) {
        reply(fail('stale-fence'));
        return;
      }
    }
    const lane = method.lane ?? 'default';
    if (!inCaps.take(caller)) {
      reply(fail('busy'));
      return;
    }
    if (!lanes.take(lane)) {
      inCaps.release(caller);
      reply(fail('busy'));
      return;
    }
    answers.start(scope, id, print);
    const deadlineMs = Math.min(frame.deadlineMs, limits.maxDeadlineMs);
    const controller = new AbortController();
    const key = keyOf(caller, principal, id);
    const stopTimer = this.clock.after(milliseconds(deadlineMs), () => {
      controller.abort();
      this.answer(key, fail('timeout'), false);
    });
    this.running.set(key, { caller, principal, scope, id, lane, controller, stopTimer });
    const context: BusRequestContext = {
      id,
      caller,
      from: this.side === 'host' ? (this.peerIdentity as ProcessIdentity) : 'host',
      ...(principal === undefined ? {} : { principal }),
      ...(frame.fence === undefined ? {} : { fence: frame.fence }),
      signal: controller.signal,
      deadlineAt: this.clock.nowMs() + deadlineMs,
    };
    // An async wrapper, so a handler that throws before its first await answers `failed` like one that rejects.
    void (async () => handler(frame.body, context))().then(
      result => this.answer(key, unwrap(method.effect, result), method.replay !== false),
      () => this.answer(key, fail('failed'), false),
    );
  }

  private cancelled(caller: PluginId, principal: HostPrincipal | undefined, id: string): void {
    const key = keyOf(caller, principal, id);
    this.running.get(key)?.controller.abort();
    this.answer(key, fail('cancelled'), true);
  }

  /** The one answer to a running request. `keep` says whether a repeat of the id gets THIS answer (not for a `timeout`). */
  private answer(key: string, result: Answer, keep: boolean): void {
    const run = this.running.get(key);
    if (run === undefined) return;
    this.running.delete(key);
    run.stopTimer();
    const { answers, inCaps, lanes, limits } = this.parts;
    inCaps.release(run.caller);
    lanes.release(run.lane);
    const echo = run.principal === undefined ? {} : { principal: run.principal };
    let frame: BusFrame = {
      t: 'res',
      id: run.id as BusRequestId,
      caller: run.caller,
      result,
      replayed: false,
      ...echo,
    };
    let size = this.transport.measure(frame);
    if (size === undefined || size > limits.maxFrameBytes) {
      result = fail(size === undefined ? 'failed' : 'too-large');
      frame = { t: 'res', id: run.id as BusRequestId, caller: run.caller, result, replayed: false, ...echo };
      size = 0;
    }
    answers.finish(run.scope, run.id, result, size, keep);
    this.emit(frame, 'hold');
    if (this.side === 'process' && this.phase === 'draining') this.drainRequested();
  }

  private drainRequested(): void {
    if (this.phase !== 'draining') {
      this.phase = 'draining';
      this.options.hooks?.onDrain?.();
    }
    if (this.parts.inCaps.held === 0) void this.sendDrained();
  }

  /** The last request has ended: the program saves what waits, then (and only then) the host is told. Once. */
  private async sendDrained(): Promise<void> {
    if (this.drainedSent) return;
    this.drainedSent = true;
    try {
      await this.options.hooks?.beforeDrained?.();
    } catch {
      // What could not be saved is the program's to have said; the host is not kept waiting for it.
    }
    if (this.phase !== 'closed') this.emit({ t: 'drained' }, 'hold');
  }
}

/** A ledgered handler answers with the store's receipt: the engine sends the value and refuses an answer without one. */
function unwrap(effect: BusEffect, result: BusResult<BusPayload | LedgeredAnswer<BusPayload>>): Answer {
  if (!result.ok || effect !== 'ledgered') return result as Answer;
  const answer = result.value as LedgeredAnswer<BusPayload>;
  return typeof answer === 'object' && answer !== null && 'receipt' in answer && 'value' in answer
    ? { ok: true, value: answer.value }
    : fail('failed');
}
