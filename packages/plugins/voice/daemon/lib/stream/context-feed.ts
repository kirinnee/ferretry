/**
 * THE CONVERSATION SNAPSHOT A VOICE TURN READS.
 *
 * A turn never fetches: it asks `terms(ferretId)` and gets, at once, the newest snapshot that is READY (or nothing yet). The
 * first ask for a ferret, and every ask once the snapshot is older than `ttlMs`, starts ONE background read of the ferret's
 * last messages; a read that fails or finds nothing keeps what was known and is tried again after the same wait. Words stay in
 * memory only: nothing here is stored or logged. At most 16 ferrets are kept; an active read keeps its slot until it finishes.
 */
import type { Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import { CONTEXT_MAX_MESSAGES, type ContextTerms, extractTerms } from './context-terms.ts';

const FRESH_MS = 8_000;
const MAX_FERRETS = 16;
/** A read that has not answered by now is given up on, so its slot is free and the ferret is tried again after the wait. */
const READ_TIMEOUT_MS = 10_000;

export interface ContextFeedParts {
  /** A ferret's newest messages, oldest first; `undefined` when they cannot be read now. */
  readonly read: (ferretId: string) => Promise<readonly string[] | undefined>;
  readonly clock: Pick<Clock, 'nowMs' | 'after'>;
  readonly ttlMs?: number;
  /** How long one read may take before it is given up on (default 10 s). */
  readonly readTimeoutMs?: number;
  /** The person's switch (`voice.yaml` › `contextTerms`), read at each ask. */
  readonly enabled: () => boolean;
}

interface Entry {
  terms: ContextTerms | undefined;
  /** When the newest read was STARTED (success or not): the next one waits a full window from it. */
  askedAt: number;
  reading: boolean;
}

export class ContextFeed {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly parts: ContextFeedParts) {}

  /** The ready snapshot for this ferret, or nothing. Synchronous, and never waits for a read. */
  terms(ferretId: string): ContextTerms | undefined {
    if (!this.parts.enabled()) return undefined;
    const now = this.parts.clock.nowMs();
    const known = this.entries.get(ferretId);
    // Do not evict an active read: asking for it again would start a second refresh of the same ferret.
    if (known === undefined && this.entries.size >= MAX_FERRETS) {
      const idle = [...this.entries].find(([, entry]) => !entry.reading)?.[0];
      if (idle === undefined) return undefined;
      this.entries.delete(idle);
    }
    const entry = known ?? { terms: undefined, askedAt: Number.NEGATIVE_INFINITY, reading: false };
    // Newest asked last, so the map's first key is the one asked longest ago.
    this.entries.delete(ferretId);
    this.entries.set(ferretId, entry);
    if (!entry.reading && now - entry.askedAt >= (this.parts.ttlMs ?? FRESH_MS)) this.refresh(ferretId, entry, now);
    return entry.terms;
  }

  size(): number {
    return this.entries.size;
  }

  private refresh(ferretId: string, entry: Entry, now: number): void {
    entry.reading = true;
    entry.askedAt = now;
    queueMicrotask(async () => {
      let cancel: () => void = () => undefined;
      try {
        const gaveUp = new Promise<undefined>(resolve => {
          cancel = this.parts.clock.after(milliseconds(this.parts.readTimeoutMs ?? READ_TIMEOUT_MS), () =>
            resolve(undefined),
          );
        });
        const messages = await Promise.race([this.parts.read(ferretId), gaveUp]);
        if (messages !== undefined) entry.terms = extractTerms(messages);
      } catch {
        // Keep what was known; the next window tries again.
      } finally {
        cancel();
        entry.reading = false;
      }
    });
  }
}

/**
 * Rows asked for to find the last {@link CONTEXT_MAX_MESSAGES} said ones: a conversation also holds instructions, summaries and what
 * Codex's sub-agents told each other, and a run of those must not push the real words out.
 */
const CONTEXT_ROWS = 40;

/** How the daemon reads a ferret's last messages: the Conversation port's transcript tail, what the owner and the ferret said. */
export const recentMessages =
  (conversation: Pick<ConversationApi, 'transcript'> | undefined) =>
  async (ferretId: string): Promise<readonly string[] | undefined> => {
    if (conversation === undefined) return undefined;
    const page = await conversation.transcript(ferretId as Parameters<typeof conversation.transcript>[0], {
      limit: CONTEXT_ROWS,
    });
    if (!page.ok) return undefined;
    return page.value.messages
      .filter(m => m.role === 'user' || m.role === 'assistant')
      .slice(-CONTEXT_MAX_MESSAGES)
      .map(m => m.text);
  };
