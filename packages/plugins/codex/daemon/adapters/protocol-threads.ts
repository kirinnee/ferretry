import type { FerretId } from '@ferretry/kernel/contract';
import type { CodexLink } from '../../contract/link.ts';
import type { CodexProtocolThread, CodexProtocolThreads } from '../../contract/protocol-route.ts';
import type { CodexEvent } from '../lib/app-server/events.ts';
import { emptyView, reduce, type CodexView } from '../lib/app-server/view.ts';

/** Identity proved from this ferret's launch binding, never from the first loaded thread. */
interface Binding {
  readonly threadId: string;
  readonly home: string;
  readonly binary: string;
}

interface Options {
  /** Recorded launch identity, including before its thread can be proved. Undefined means no protocol launch. */
  generation(ferret: FerretId): Promise<string | undefined>;
  /** Undefined for a typed launch or while its thread is not proved yet. */
  resolve(ferret: FerretId): Promise<Binding | undefined>;
  open(binding: Binding, ferret: FerretId): CodexLink<CodexEvent> & { start(): void };
}

type Thread = CodexProtocolThread<CodexEvent, CodexView>;
/** A sampler must get another ask even when the server refuses resume indefinitely. */
const READER_READY_TIMEOUT_MS = 1_000;
interface Entry {
  active: boolean;
  pending: Promise<Thread | undefined>;
  link: CodexLink<CodexEvent> | undefined;
  readonly fence: Promise<string | undefined | null> | undefined;
  ready: { readonly thread: Thread | undefined } | undefined;
  readonly readers: Set<(thread: Thread | undefined) => void>;
}

/**
 * Owns one live connection/view per ferret, shared by drafts, turn operations and the tail. Parsing/reduction stays pure.
 * A launch/stop releases its entry; daemon shutdown closes the registry. A reader's abort never cancels another reader.
 */
export class CodexProtocolConnections implements CodexProtocolThreads<CodexEvent, CodexView> {
  readonly #options: Options;
  readonly #entries = new Map<FerretId, Entry>();
  readonly #released = new Map<FerretId, Promise<string | undefined | null>>();
  #closed = false;

  constructor(options: Options) {
    this.#options = options;
  }

  async thread(ferret: FerretId, signal: AbortSignal): Promise<Thread | undefined> {
    if (this.#closed || signal.aborted) return undefined;
    let entry = this.#entries.get(ferret);
    if (entry === undefined) {
      // Resolution begins after the entry is installed, so even a synchronous refusal cannot leave a dead entry behind.
      const fresh: Entry = {
        active: true,
        pending: Promise.resolve(undefined),
        link: undefined,
        fence: this.#released.get(ferret),
        ready: undefined,
        readers: new Set(),
      };
      this.#entries.set(ferret, fresh);
      fresh.pending = this.#connect(ferret, fresh).then(thread => {
        fresh.ready = { thread };
        if (thread === undefined && this.#entries.get(ferret) === fresh) this.#entries.delete(ferret);
        for (const finish of fresh.readers) finish(thread);
        return thread;
      });
      entry = fresh;
    }
    const thread = entry.ready === undefined ? await this.#read(entry, signal) : entry.ready.thread;
    return signal.aborted || !entry.active ? undefined : thread;
  }

  /** Only the reader gives up. Expired readers leave no callbacks on the potentially never-settling shared promise. */
  #read(entry: Entry, signal: AbortSignal): Promise<Thread | undefined> {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(READER_READY_TIMEOUT_MS)]);
    return new Promise(resolve => {
      const finish = (thread: Thread | undefined): void => {
        entry.readers.delete(finish);
        bounded.removeEventListener('abort', abort);
        resolve(thread);
      };
      const abort = (): void => finish(undefined);
      entry.readers.add(finish);
      bounded.addEventListener('abort', abort, { once: true });
      if (bounded.aborted) abort();
    });
  }

  async #connect(ferret: FerretId, entry: Entry): Promise<Thread | undefined> {
    let opened: CodexLink<CodexEvent> | undefined;
    try {
      const generation = await this.#options.generation(ferret);
      const released = await entry.fence;
      if (generation === undefined || released === null || generation === released || !entry.active) return undefined;
      const binding = await this.#options.resolve(ferret);
      if (binding === undefined || !entry.active) return undefined;
      // A launch may change while proving its rollout/locating Codex. Never attach that proof to a newer process.
      if ((await this.#options.generation(ferret)) !== generation || !entry.active) return undefined;
      const link = this.#options.open(binding, ferret);
      opened = link;
      entry.link = link;
      let view = emptyView;
      const initialized = Promise.withResolvers<boolean>();
      const gap = (): void => {
        view = reduce(view, { type: 'reconnected', threadId: binding.threadId });
      };
      // Subscribe before start: even a synchronously delivered first snapshot belongs to this view.
      const events = link.events();
      void (async () => {
        try {
          for await (const event of events) {
            if (event.threadId === null || event.threadId === binding.threadId) view = reduce(view, event);
            if (event.type === 'thread-snapshot' && event.threadId === binding.threadId) initialized.resolve(true);
          }
        } catch {
          // A failed event source is a gap too, never an eternally working turn.
        } finally {
          initialized.resolve(false);
          gap();
          entry.active = false;
          if (this.#entries.get(ferret) === entry) this.#entries.delete(ferret);
          await link.stop();
        }
      })();
      link.start();
      if (!(await initialized.promise) || !entry.active) return undefined;
      return { threadId: binding.threadId, link, view: () => view };
    } catch {
      await opened?.stop();
      return undefined;
    }
  }

  async release(ferret: FerretId): Promise<void> {
    // Install the fence before any await, including when no reader ever created an entry. If state cannot be read,
    // fail closed until the next explicit release/launch can establish its generation.
    const fence = this.#options.generation(ferret).catch(() => null);
    this.#released.set(ferret, fence);
    const entry = this.#entries.get(ferret);
    if (entry === undefined) {
      await fence;
      return;
    }
    entry.active = false;
    this.#entries.delete(ferret);
    // A connect waiting for its initial snapshot must be stopped before awaiting its promise.
    await entry.link?.stop();
    const thread = await entry.pending;
    await thread?.link.stop();
    await fence;
  }

  async close(): Promise<void> {
    this.#closed = true;
    await Promise.all([...this.#entries.keys()].map(ferret => this.release(ferret)));
  }
}
