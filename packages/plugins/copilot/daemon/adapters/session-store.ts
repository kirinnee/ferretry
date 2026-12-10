import type { FencedPath, FerretId, KernelPorts, RedactionScope } from '@ferretry/kernel/contract';
import type { BoundTranscriptReader, FoundConversation, TranscriptEntry } from '@ferretry/core-ferrets/contract';
import { instantFromEpochMs, milliseconds, type Instant, type JsonValue } from '@ferretry/std';
import { COPILOT_SESSION_ID, COPILOT_SESSIONS } from '../../contract/index.ts';
import { decodeEvents, eventEntries, eventSession, eventUsage } from '../lib/events.ts';

/** A day of a very busy session is a few MB; anything larger is refused rather than read whole. */
const MAX_EVENTS_BYTES = 64 * 1024 * 1024;
const POLL_MS = 1000;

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
  /** The events file of a session in a ferret's home, or `undefined` while the CLI has not written it yet. */
  const events = async (ferret: FerretId, session?: string) => {
    const id = session ?? (await binding(ferret));
    if (!COPILOT_SESSION_ID.test(id)) throw new Error('Copilot needs a valid session ID');
    const home = kernel.roots.root('agent-homes', { ferret, subfolder: ferret });
    const at = home.resolve(`session-state/${id}/events.jsonl`);
    if (!at.ok) throw new Error('The Copilot session could not be placed');
    if ((await home.lstat(at.value))?.kind !== 'file') return undefined;
    return decodeEvents(await home.readText(at.value, MAX_EVENTS_BYTES));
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
  return {
    events,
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
