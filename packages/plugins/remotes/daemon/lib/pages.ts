import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import {
  chunksOf,
  FrameLink,
  LINK_CLOSES,
  type RemoteEnd,
  type RemoteOpen,
  type RemotePagesApi,
  type RemotePageSpec,
  type RemoteProcess,
} from '../../contract/index.ts';
import {
  MAX_PAGE_BROWSERS,
  PAGE_OPENS_WITHIN_MS,
  type PageHostFrame,
  type PageWorkerFrame,
  PageWorkerFrameSchema,
} from '../../contract/page-wire.ts';
import type { LiveWorker, WorkerRegistry } from './registry.ts';

/** The worker answers by itself when its program is slow; this is for one that says nothing at all. */
const ANSWER_WITHIN_MS = PAGE_OPENS_WITHIN_MS + 15_000;

interface Live {
  readonly output: ReadableStreamDefaultController<Uint8Array>;
  readonly ended: (end: RemoteEnd) => void;
  /** Waits for the one answer to the opening; gone once it came. */
  answer: ((refused?: string) => void) | undefined;
  cancel: () => void;
}

const no = (sentence: string): RemoteOpen => ({ ok: false, sentence });
const encoder = new TextEncoder();

/** Whether the worker says that a yes there can open pages. It is asked before every byte on that lane: an end that does not know it ends the link. */
const takesPages = (worker: LiveWorker): boolean => worker.relay && (worker.commands?.can.includes('page') ?? false);

/** One link's pages lane. What the worker sends is read by a strict shape and taken only for a browser this side asked for. */
class LinkPages {
  readonly #frames: FrameLink<PageWorkerFrame, PageHostFrame>;
  readonly #live = new Map<number, Live>();
  #next = 1;
  #over = false;

  constructor(
    private readonly worker: LiveWorker,
    private readonly clock: Pick<Clock, 'after'>,
    gone: () => void,
  ) {
    this.#frames = new FrameLink<PageWorkerFrame, PageHostFrame>(worker.lane('pages'), PageWorkerFrameSchema);
    this.#frames.onFrame(frame => this.#hear(frame));
    this.#frames.onEnd(why => {
      this.#over = true;
      gone();
      const sentence = 'The link to that computer was lost, so its browser for this was closed.';
      for (const [ch, live] of [...this.#live]) this.#finish(ch, live, { code: null, sentence, linkLost: true });
      worker.end({ code: LINK_CLOSES.badChannel.code, reason: why.slice(0, 200) });
    });
  }

  async open(spec: RemotePageSpec, allowed: () => boolean): Promise<RemoteOpen> {
    if (this.#over) return no('That computer is not connected.');
    if (this.#live.size >= MAX_PAGE_BROWSERS)
      return no(`${MAX_PAGE_BROWSERS} browsers run there already. Wait until one has closed.`);
    // The last word, with no await between it and the write.
    if (!allowed()) return no('Nothing allows pages there any more.');
    const ch = this.#next++;
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const output = new ReadableStream<Uint8Array>({
      start: own => {
        controller = own;
      },
    });
    let ended!: (end: RemoteEnd) => void;
    const over = new Promise<RemoteEnd>(done => {
      ended = done;
    });
    const live: Live = { output: controller, ended, answer: undefined, cancel: () => undefined };
    const close = (): void => void (this.#live.has(ch) && this.#frames.send({ t: 'close', ch }));
    const process: RemoteProcess = {
      output,
      ended: over,
      close,
      write: text => {
        if (this.#live.has(ch)) for (const part of chunksOf(text)) this.#frames.send({ t: 'data', ch, text: part });
      },
    };
    return await new Promise<RemoteOpen>(done => {
      this.#live.set(ch, live);
      live.answer = refused => {
        live.answer = undefined;
        live.cancel();
        done(refused === undefined ? { ok: true, process } : no(refused));
      };
      // Not one word about it: it may stand or not. It is closed in case it does, and its channel stays ours until the worker answers.
      live.cancel = this.clock.after(milliseconds(ANSWER_WITHIN_MS), () => {
        close();
        live.answer?.('That computer did not answer in time.');
      });
      const { id, ferret, view, prefix } = spec;
      this.#frames.send({ t: 'open', ch, id, ferret, view: { width: view.width, height: view.height }, prefix });
    });
  }

  #hear(frame: PageWorkerFrame): void {
    const live = this.#live.get(frame.ch);
    if (live === undefined) this.worker.end(LINK_CLOSES.badChannel);
    else if (frame.t === 'opened') live.answer?.();
    else if (frame.t === 'data') {
      live.output.enqueue(encoder.encode(frame.text));
      if (frame.text !== '') this.#frames.send({ t: 'took', ch: frame.ch, chars: frame.text.length });
    } else
      this.#finish(frame.ch, live, {
        code: frame.t === 'ended' ? frame.code : null,
        sentence: frame.sentence ?? 'The browser there has ended.',
      });
  }

  #finish(ch: number, live: Live, end: RemoteEnd): void {
    this.#live.delete(ch);
    live.cancel();
    live.answer?.(end.sentence);
    try {
      live.output.close();
    } catch {
      // Whoever read it has let go of it already.
    }
    live.ended(end);
  }
}

/** The pages half of {@link RemotesApi}: over the links that came by the relay from a worker that said pages open there. */
export class RemotePages implements RemotePagesApi {
  readonly #links = new Map<string, LinkPages>();

  constructor(registry: WorkerRegistry, clock: Pick<Clock, 'after'>) {
    registry.onLinked(worker => {
      if (!takesPages(worker)) {
        // It was sent none: bytes here are a worker that does not keep to the wire.
        worker.lane('pages').onData(() => worker.end(LINK_CLOSES.badChannel));
        return;
      }
      const link: LinkPages = new LinkPages(worker, clock, () => {
        if (this.#links.get(worker.id) === link) this.#links.delete(worker.id);
      });
      this.#links.set(worker.id, link);
    });
  }

  async open(worker: string, spec: RemotePageSpec, allowed: () => boolean): Promise<RemoteOpen> {
    return (
      (await this.#links.get(worker)?.open(spec, allowed)) ??
      no('That computer is not connected, or pages do not open there.')
    );
  }
}
