import type { Clock, Log, SocketDownstream, SocketEnded, SocketFrame, SocketHandler } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import {
  HELLO_DEADLINE_MS,
  LaneMux,
  LINK_CLOSES,
  REMOTES_PROTOCOL,
  type Welcome,
  parseHello,
} from '../../contract/index.ts';
import type { LinkClose, WorkerRegistry } from './registry.ts';
import { StreamByteLink } from './stream-link.ts';

export interface WorkerLinkDeps {
  readonly downstream: SocketDownstream;
  /** The device id the session PROVED, read from the kernel-stamped principal. */
  readonly workerId: string;
  /** Whether the kernel stamped the session as come through the relay. */
  readonly relay: boolean;
  readonly registry: WorkerRegistry;
  readonly clock: Pick<Clock, 'after' | 'now'>;
  readonly log: Log;
}

/** The most a sealed stream-close reason may say. */
const CLOSE_REASON_MAX = 200;

type Phase = 'hello' | 'linked' | 'over';

const bytesOf = (frame: Exclude<SocketFrame, string>): Uint8Array =>
  frame instanceof ArrayBuffer
    ? new Uint8Array(frame)
    : new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength);

/**
 * One worker's link, from the stream opening to its end. FAIL CLOSED: the first frame must be a hello (text), and a
 * binary frame before it, a text frame after it, a hello that does not parse or says a capability Ferretry cannot run, or
 * no hello inside the deadline each end the link with a sentence. Nothing about a worker is stored until its hello is
 * accepted, and the identity is the session's, never the hello's.
 */
export class WorkerLink implements SocketHandler {
  readonly #stream: StreamByteLink;
  readonly #lanes: LaneMux;
  #phase: Phase = 'hello';
  #cancelDeadline: (() => void) | undefined;
  #release: (() => void) | undefined;

  constructor(private readonly deps: WorkerLinkDeps) {
    this.#stream = new StreamByteLink(deps.downstream, deps.clock);
    // A frame no lane can read ends the whole link: the bytes after it cannot be told from anything.
    this.#lanes = new LaneMux(this.#stream, sentence => this.#refuse(LINK_CLOSES.badChannel, sentence));
  }

  async open(): Promise<void> {
    this.#cancelDeadline = this.deps.clock.after(milliseconds(HELLO_DEADLINE_MS), () => {
      if (this.#phase === 'hello') this.#refuse(LINK_CLOSES.helloLate, 'No hello arrived in time.');
    });
  }

  fromClient(frame: SocketFrame): void {
    if (this.#phase === 'over') return;
    if (this.#phase === 'hello') {
      if (typeof frame !== 'string') this.#refuse(LINK_CLOSES.badHello, 'The first message must be a hello.');
      else this.#hello(frame);
      return;
    }
    // Linked: only bus bytes. A text frame is a worker that lost its place in the protocol.
    if (typeof frame === 'string') this.#refuse(LINK_CLOSES.badHello, 'After the welcome only bus frames are sent.');
    else this.#stream.receive(bytesOf(frame));
  }

  close(_ended?: SocketEnded): void {
    if (this.#phase === 'over') return;
    this.#phase = 'over';
    this.#cancelDeadline?.();
    this.#release?.();
    this.#stream.finish();
  }

  #hello(text: string): void {
    this.#cancelDeadline?.();
    const parsed = parseHello(text);
    if (!parsed.ok) {
      this.#refuse(LINK_CLOSES.badHello, parsed.sentence);
      return;
    }
    const admitted = this.deps.registry.admit(
      {
        id: this.deps.workerId,
        name: parsed.hello.name,
        capabilities: parsed.hello.capabilities,
        ...(parsed.hello.counts === undefined ? {} : { counts: parsed.hello.counts }),
        ...(parsed.hello.commands === undefined ? {} : { commands: parsed.hello.commands }),
        relay: this.deps.relay,
        linkedAt: String(this.deps.clock.now()),
        bytes: this.#stream,
        lane: name => this.#lanes.lane(name),
        end: close => this.#end(close),
      },
      () => {
        this.#phase = 'linked';
        const welcome: Welcome = {
          t: 'welcome',
          protocol: REMOTES_PROTOCOL,
          worker: this.deps.workerId,
          ...(parsed.notes === undefined ? {} : { notes: [...parsed.notes] }),
        };
        this.deps.downstream.send(JSON.stringify(welcome));
      },
    );
    if (!admitted.ok) {
      this.#refuse(admitted.close, admitted.close.reason);
      return;
    }
    this.#release = admitted.release;
    for (const note of parsed.notes ?? [])
      this.deps.log.warn('a worker hello was clipped', { worker: this.deps.workerId, note });
    this.deps.log.info('a worker linked', {
      worker: this.deps.workerId,
      capabilities: [...parsed.hello.capabilities, ...(parsed.hello.commands === undefined ? [] : ['terminal'])].join(
        ',',
      ),
    });
  }

  /** The daemon ends the link (a newer link, a revoke): the worker is told why by the close itself. */
  #end(close: LinkClose): void {
    if (this.#phase === 'over') return;
    this.deps.downstream.close(close.code, close.reason);
    this.close();
  }

  /** The sentence rides the close itself: a close discards what is still queued, so a separate message would never arrive. */
  #refuse(close: LinkClose, sentence: string): void {
    if (this.#phase === 'over') return;
    this.deps.log.warn('a worker link was refused', { worker: this.deps.workerId, reason: close.reason });
    this.#end({ code: close.code, reason: sentence.slice(0, CLOSE_REASON_MAX) });
  }
}
