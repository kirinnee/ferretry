import type { FencedPath, FerretId, KernelPorts, RedactionScope } from '@ferretry/kernel/contract';
import type { BoundTranscriptReader, FoundConversation, TranscriptEntry } from '@ferretry/core-ferrets/contract';
import { instantFromEpochMs, milliseconds, type Instant, type JsonValue } from '@ferretry/std';
import { COPILOT_SESSION_ID, COPILOT_SESSIONS } from '../../contract/index.ts';
import { decodeEvents, decodeTail, eventEntries, eventSession, eventUsage, replyDraft } from '../lib/events.ts';

/** A day of a very busy session is a few MB; anything larger is refused rather than read whole. */
const MAX_EVENTS_BYTES = 64 * 1024 * 1024;
const POLL_MS = 1000;
/** A reply draft is read from the end of the file only: a few hundred deltas, never the whole session. */
export const DRAFT_TAIL_BYTES = 256 * 1024;

/** What the last draft ask saw of a ferret's events file, so an ask while the file has not moved costs one `lstat`. */
interface DraftSeen {
  readonly session: string;
  readonly size: number;
  readonly modified: Instant;
  readonly draft: { readonly id: string; readonly text: string } | undefined;
}

/** Every string of a JSON value masked, its shape kept: an array stays an array. */
export const scrub = async (value: JsonValue, mask: (text: string) => Promise<string>): Promise<JsonValue> => {
  if (typeof value === 'string') return await mask(value);
  if (Array.isArray(value)) {
    const items: JsonValue[] = [];
    for (const item of value) items.push(await scrub(item, mask));
    return items;
  }
  if (typeof value === 'object' && value !== null) {
    const fields: Array<[string, JsonValue]> = [];
    for (const [key, item] of Object.entries(value)) fields.push([key, await scrub(item, mask)]);
    return Object.fromEntries(fields);
  }
  return value;
};

/** The scope's sliced `textAsync` when it has one (the event loop gets a turn between slices), else its `text`. */
const asyncMask =
  (scope: RedactionScope) =>
  async (text: string): Promise<string> =>
    scope.textAsync === undefined ? scope.text(text) : await scope.textAsync(text);

/** Reads the one session a ferret's launch named, from that ferret's own `session-state`, and nothing else. */
export function sessionStore(kernel: Pick<KernelPorts, 'roots' | 'state' | 'clock' | 'redaction'>) {
  const binding = async (ferret: FerretId) => {
    const found = await kernel.state.read(COPILOT_SESSIONS, ferret);
    if (!found.ok || found.value === undefined) throw new Error('Copilot has no proved session for this ferret');
    return found.value.session;
  };
  /** Where a session's events file lies in a ferret's home (the bound session when none is named). */
  const place = async (ferret: FerretId, session?: string) => {
    const id = session ?? (await binding(ferret));
    if (!COPILOT_SESSION_ID.test(id)) throw new Error('Copilot needs a valid session ID');
    const home = kernel.roots.root('agent-homes', { ferret, subfolder: ferret });
    const at = home.resolve(`session-state/${id}/events.jsonl`);
    if (!at.ok) throw new Error('The Copilot session could not be placed');
    return { id, home, at: at.value };
  };
  /** The events file of a session in a ferret's home, or `undefined` while the CLI has not written it yet. */
  const events = async (ferret: FerretId, session?: string) => {
    const { home, at } = await place(ferret, session);
    if ((await home.lstat(at))?.kind !== 'file') return undefined;
    return decodeEvents(await home.readText(at, MAX_EVENTS_BYTES));
  };
  const seen = new Map<FerretId, DraftSeen>();
  /** The reply being written now, from the last window of the bound session's events file; masked like a transcript entry. */
  const draft = async (ferret: FerretId) => {
    const { id: session, home, at } = await place(ferret);
    const stat = await home.lstat(at);
    if (stat?.kind !== 'file') return undefined;
    const last = seen.get(ferret);
    if (last?.session === session && last.size === stat.size && last.modified === stat.modified) return last.draft;
    const tail = await home.readTail(at, DRAFT_TAIL_BYTES);
    const whole = tail.size <= tail.bytes.length;
    const found = replyDraft(decodeTail(new TextDecoder().decode(tail.bytes), whole), whole);
    const masked =
      found === undefined
        ? undefined
        : await kernel.redaction.read(async scope => ({ id: found.id, text: await asyncMask(scope)(found.text) }));
    seen.set(ferret, { session, size: stat.size, modified: stat.modified, draft: masked });
    return masked;
  };
  const mask = async (entry: TranscriptEntry): Promise<TranscriptEntry> =>
    kernel.redaction.read(async scope => {
      const text = asyncMask(scope);
      return {
        ...entry,
        ...(entry.text === undefined ? {} : { text: await text(entry.text) }),
        ...(entry.data === undefined ? {} : { data: await scrub(entry.data, text) }),
      };
    });
  const entriesOf = async (ferret: FerretId) =>
    Promise.all(eventEntries((await events(ferret)) ?? []).map(entry => mask(entry)));
  const reader = (ferret: FerretId): BoundTranscriptReader => ({
    async read(after, limit) {
      const entries = await entriesOf(ferret);
      const cursor = after === undefined ? -1 : entries.findIndex(entry => entry.id === after);
      if (after !== undefined && cursor === -1) return [];
      const remaining = entries.slice(cursor + 1);
      return limit === undefined ? remaining : remaining.slice(0, Math.max(0, Math.floor(limit)));
    },
    async find(id) {
      return (await entriesOf(ferret)).find(entry => entry.id === id);
    },
    async *follow(signal) {
      const seen = new Set<string>();
      while (!signal.aborted) {
        for (const entry of await entriesOf(ferret)) {
          if (signal.aborted) return;
          if (seen.has(entry.id)) continue;
          seen.add(entry.id);
          yield entry;
        }
        if (signal.aborted) return;
        try {
          // read-scoped: none — sleeps on the clock; reads no text
          await kernel.clock.sleep(milliseconds(POLL_MS), signal);
        } catch (error) {
          if (!signal.aborted) throw error;
        }
      }
    },
  });
  /**
   * One stat of the events file this ferret's CURRENT launch bound (`Harness.transcriptStamp`): what the Tail's roster asks to learn
   * which file to read. The binding is the one `bind` wrote at the last launch, so a resume or a relaunch names its own session's
   * file. `undefined` for a ferret with no binding (one on the ACP route), a file the CLI has not written yet, or anything that is
   * not a plain file there (a link is never followed). Never rejects.
   */
  const stamp = async (
    ferret: FerretId,
  ): Promise<{ readonly file: string; readonly size: number; readonly mtimeMs: number } | undefined> => {
    try {
      const { home, at } = await place(ferret);
      const stat = await home.lstat(at);
      if (stat?.kind !== 'file') return undefined;
      return { file: at, size: stat.size, mtimeMs: Date.parse(stat.modified) };
    } catch {
      return undefined;
    }
  };
  return {
    events,
    draft,
    stamp,
    async bind(ferret: FerretId, session: string) {
      await kernel.state.write(COPILOT_SESSIONS, { format: 1, session }, ferret);
    },
    transcript: {
      read: async (ferret: FerretId, after?: string, limit?: number) => reader(ferret).read(after, limit),
      find: async (ferret: FerretId, id: string) => reader(ferret).find(id),
      follow: (ferret: FerretId, signal: AbortSignal) => reader(ferret).follow(signal),
    },
    usage: {
      async turns(ferret: FerretId, since?: Instant) {
        return eventUsage((await events(ferret)) ?? []).filter(turn => since === undefined || turn.at >= since);
      },
    },
    conversations: {
      async list(folder?: FencedPath): Promise<readonly FoundConversation[]> {
        const found: FoundConversation[] = [];
        // Only bindings in this plugin's own state; never inspect the owner's ~/.copilot.
        for (const name of await kernel.state.list(COPILOT_SESSIONS)) {
          try {
            const session = await binding(name as FerretId);
            const info = eventSession((await events(name as FerretId)) ?? []);
            if (info?.folder === undefined) continue;
            if (folder !== undefined && info.folder !== folder) continue;
            found.push(
              await kernel.redaction.read(async scope => {
                const text = asyncMask(scope);
                return {
                  id: session,
                  folder: await text(info.folder ?? ''),
                  ...(info.title === undefined ? {} : { title: await text(info.title) }),
                  updatedAt: instantFromEpochMs(info.updatedAt),
                };
              }),
            );
          } catch {
            /* An unreadable private session is never guessed from recency or from a different home. */
          }
        }
        return found;
      },
    },
  };
}
