import type { Cancel, Clock, Log } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import {
  type ByteLink,
  ChannelReader,
  type DaemonMessage,
  type LinkedWorker,
  type Picture,
  type WorkerMessage,
  WorkerMessageSchema,
  encodeMessage,
} from '@ferretry/plugin-remotes/contract';
import { PHONE_REFUSALS, PhoneRefused, WORKER_ANSWER_MS } from '../../contract/index.ts';

/** Past this many unsent bytes the worker is not keeping up: input is refused with a sentence instead of queued. */
const OUTBOX_LIMIT_BYTES = 64 * 1024;
/** The most acts waiting for a worker's answer at once. */
const MAX_PENDING = 16;

export interface ChannelEvents {
  readonly phones: (message: Extract<WorkerMessage, { t: 'phones' }>) => void;
  readonly ended: (phone: string) => void;
  readonly picture: (picture: Picture) => void;
  /** The channel is over: a bad frame, or the link ended. */
  readonly over: () => void;
}

type Answer = Extract<WorkerMessage, { t: 'result' | 'tree' }>;

/**
 * One worker's channel, daemon side: reads its frames (failing closed: a bad frame closes the link), writes the daemon's
 * messages, and pairs each act that waits with the worker's answer. Writes never wait and never grow: what the link cannot take
 * now sits in a small outbox, and past its limit a send is refused ("busy") rather than queued.
 */
export class WorkerChannel {
  readonly #reader = new ChannelReader<WorkerMessage>(WorkerMessageSchema);
  /** This worker's phones lane: the one byte stream this channel reads and writes. */
  private readonly phones: ByteLink;
  readonly #pending = new Map<
    number,
    { resolve: (answer: Answer) => void; reject: (error: Error) => void; cancel: Cancel }
  >();
  #outbox: Uint8Array[] = [];
  #outboxBytes = 0;
  #next = 1;
  #over = false;
  readonly #cancels: Cancel[] = [];

  constructor(
    private readonly worker: LinkedWorker,
    private readonly clock: Pick<Clock, 'after'>,
    private readonly log: Log,
    private readonly events: ChannelEvents,
  ) {
    this.phones = worker.lane('phones');
    this.#cancels.push(
      this.phones.onData(run => this.#feed(run)),
      this.phones.onWritable(() => this.#drain()),
      this.phones.onClose(() => this.#end()),
    );
  }

  /** A message that expects no answer (touch, key, text). Refused with a sentence when the worker is behind. */
  send(message: DaemonMessage): void {
    const frame = encodeMessage(message);
    if (frame === undefined || this.#over) throw new PhoneRefused(PHONE_REFUSALS.gone);
    if (this.#outboxBytes + frame.length > OUTBOX_LIMIT_BYTES) throw new PhoneRefused(PHONE_REFUSALS.busy);
    this.#outbox.push(frame);
    this.#outboxBytes += frame.length;
    this.#drain();
  }

  /** A message the worker answers (open, close, tree): resolves with its answer, or throws the refusal after the deadline. */
  async ask(build: (req: number) => DaemonMessage): Promise<Answer> {
    if (this.#pending.size >= MAX_PENDING) throw new PhoneRefused(PHONE_REFUSALS.busy);
    const req = this.#next;
    this.#next = this.#next >= 0x7fff_ffff ? 1 : this.#next + 1;
    const answered = new Promise<Answer>((resolve, reject) => {
      const cancel = this.clock.after(milliseconds(WORKER_ANSWER_MS), () => {
        this.#pending.delete(req);
        reject(new PhoneRefused(PHONE_REFUSALS.silent));
      });
      this.#pending.set(req, {
        resolve: answer => {
          cancel();
          resolve(answer);
        },
        reject,
        cancel,
      });
    });
    try {
      this.send(build(req));
    } catch (error) {
      this.#pending.get(req)?.cancel();
      this.#pending.delete(req);
      throw error;
    }
    return answered;
  }

  /** Ends this side of the channel; the link itself is Remotes'. */
  close(): void {
    this.#end();
  }

  #drain(): void {
    for (let head = this.#outbox[0]; head !== undefined && !this.#over; head = this.#outbox[0]) {
      const taken = this.phones.write(head);
      if (taken <= 0) return;
      this.#outboxBytes -= taken;
      if (taken >= head.length) this.#outbox.shift();
      else this.#outbox[0] = head.subarray(taken);
    }
  }

  #feed(run: Uint8Array): void {
    if (this.#over) return;
    const step = this.#reader.feed(run);
    if (!step.ok) {
      this.log.warn('a worker channel was closed', { worker: this.worker.id, reason: step.sentence });
      this.worker.endBadChannel();
      this.#end();
      return;
    }
    for (const frame of step.frames) {
      if (frame.kind === 'picture') this.events.picture(frame.picture);
      else this.#message(frame.message);
    }
  }

  #message(message: WorkerMessage): void {
    switch (message.t) {
      case 'phones':
        this.events.phones(message);
        return;
      case 'ended':
        this.events.ended(message.phone);
        return;
      case 'result':
      case 'tree': {
        // An answer nobody asked for (or already timed out) is ignored: the worker cannot make the daemon act by answering.
        const waiting = this.#pending.get(message.req);
        if (waiting === undefined) return;
        this.#pending.delete(message.req);
        waiting.resolve(message);
      }
    }
  }

  #end(): void {
    if (this.#over) return;
    this.#over = true;
    for (const cancel of this.#cancels) cancel();
    this.#outbox = [];
    for (const waiting of this.#pending.values()) {
      waiting.cancel();
      waiting.reject(new PhoneRefused(PHONE_REFUSALS.gone));
    }
    this.#pending.clear();
    this.events.over();
  }
}
