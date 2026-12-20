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
  /** Undefined for a typed launch or while its thread is not proved yet. */
  resolve(ferret: FerretId): Promise<Binding | undefined>;
  open(binding: Binding, ferret: FerretId): CodexLink<CodexEvent> & { start(): void };
}

type Thread = CodexProtocolThread<CodexEvent, CodexView>;
interface Entry {
  active: boolean;
  pending: Promise<Thread | undefined>;
}

/**
 * Owns one live connection/view per ferret, shared by drafts, turn operations and the tail. Parsing/reduction stays pure.
 * A launch/stop releases its entry; daemon shutdown closes the registry. A reader's abort never cancels another reader.
 */
export class CodexProtocolConnections implements CodexProtocolThreads<CodexEvent, CodexView> {
  readonly #options: Options;
  readonly #entries = new Map<FerretId, Entry>();
  #closed = false;

  constructor(options: Options) {
    this.#options = options;
  }

  async thread(ferret: FerretId, signal: AbortSignal): Promise<Thread | undefined> {
    if (this.#closed || signal.aborted) return undefined;
    let entry = this.#entries.get(ferret);
    if (entry === undefined) {
      // Resolution begins after the entry is installed, so even a synchronous refusal cannot leave a dead entry behind.
      const fresh: Entry = { active: true, pending: Promise.resolve(undefined) };
      this.#entries.set(ferret, fresh);
      fresh.pending = this.#connect(ferret, fresh);
      entry = fresh;
    }
    const thread = await entry.pending;
    if (thread === undefined && this.#entries.get(ferret) === entry) this.#entries.delete(ferret);
    return signal.aborted || !entry.active ? undefined : thread;
  }

  async #connect(ferret: FerretId, entry: Entry): Promise<Thread | undefined> {
    let opened: CodexLink<CodexEvent> | undefined;
    try {
      const binding = await this.#options.resolve(ferret);
      if (binding === undefined || !entry.active) return undefined;
      const link = this.#options.open(binding, ferret);
      opened = link;
      let view = emptyView;
      const gap = (): void => {
        view = reduce(view, { type: 'reconnected', threadId: binding.threadId });
      };
      // Subscribe before start: even a synchronously delivered first snapshot belongs to this view.
      const events = link.events();
      void (async () => {
        try {
          for await (const event of events) {
            if (event.threadId === null || event.threadId === binding.threadId) view = reduce(view, event);
          }
        } catch {
          // A failed event source is a gap too, never an eternally working turn.
        } finally {
          gap();
          entry.active = false;
          if (this.#entries.get(ferret) === entry) this.#entries.delete(ferret);
          await link.stop();
        }
      })();
      link.start();
      return { threadId: binding.threadId, link, view: () => view };
    } catch {
      await opened?.stop();
      return undefined;
    }
  }

  async release(ferret: FerretId): Promise<void> {
    const entry = this.#entries.get(ferret);
    if (entry === undefined) return;
    entry.active = false;
    this.#entries.delete(ferret);
    const thread = await entry.pending;
    await thread?.link.stop();
  }

  async close(): Promise<void> {
    this.#closed = true;
    await Promise.all([...this.#entries.keys()].map(ferret => this.release(ferret)));
  }
}
