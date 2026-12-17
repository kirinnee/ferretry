import type { FerretId, KernelPorts, RedactionScope, RootHandle } from '@ferretry/kernel/contract';
import type { BoundTranscriptReader } from '@ferretry/core-ferrets/contract';
import { milliseconds } from '@ferretry/std';
import { KIRO_SESSION_ID } from '../../contract/index.ts';
import { decodeMessages, type MessageEntry, messageEntries, sessionInfo } from '../lib/messages.ts';

/** A long conversation is a few MB; anything over this is refused rather than read whole. */
const MAX_MESSAGES_BYTES = 64 * 1024 * 1024;
const MAX_SESSION_BYTES = 1024 * 1024;
const POLL_MS = 1000;
const SESSIONS = 'kiro/sessions';
const PLAIN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;

/** The scope's sliced `textAsync` when it has one (the event loop gets a turn between slices), else its `text`. */
const asyncMask =
  (scope: RedactionScope) =>
  async (text: string): Promise<string> =>
    scope.textAsync === undefined ? scope.text(text) : await scope.textAsync(text);

/**
 * Reads Kiro's own saved conversation for a ferret: `<KIRO_HOME>/sessions/<workspace hash>/sess_<uuid>/` in the ferret's PRIVATE
 * home (`KIRO_HOME` is a sibling of `HOME` there, whatever sign-in the ferret uses), and nothing outside it. The home is one
 * ferret's, so the session written last is the one its pane is in. A ferret that has not said anything yet has none: empty
 * answers, never a guess from another home.
 */
export function sessionStore(kernel: Pick<KernelPorts, 'roots' | 'clock' | 'redaction'>) {
  const place = (root: RootHandle, relative: string) => {
    const at = root.resolve(relative);
    if (!at.ok) throw new Error('The Kiro session could not be placed');
    return at.value;
  };
  const names = async (root: RootHandle, relative: string): Promise<readonly string[]> => {
    const at = place(root, relative);
    return (await root.lstat(at))?.kind === 'directory' ? await root.list(at) : [];
  };
  const fileAt = async (root: RootHandle, relative: string) => {
    const at = place(root, relative);
    return (await root.lstat(at))?.kind === 'file' ? at : undefined;
  };
  /** The `messages.jsonl` of the ferret's newest readable session, as the folder it is read from. */
  const newest = async (ferret: FerretId): Promise<string | undefined> => {
    if (!PLAIN.test(ferret)) return undefined;
    const root = kernel.roots.root('agent-homes', { ferret, subfolder: ferret });
    let best: { readonly folder: string; readonly updatedAt: number } | undefined;
    for (const workspace of await names(root, SESSIONS)) {
      // `cli` holds the prompt history, not a conversation.
      if (!PLAIN.test(workspace) || workspace === 'cli') continue;
      for (const session of await names(root, `${SESSIONS}/${workspace}`)) {
        if (!KIRO_SESSION_ID.test(session) || !session.startsWith('sess_')) continue;
        const folder = `${SESSIONS}/${workspace}/${session}`;
        const info = await fileAt(root, `${folder}/session.json`);
        const messages = await fileAt(root, `${folder}/messages.jsonl`);
        if (info === undefined || messages === undefined) continue;
        const read = sessionInfo(await root.readText(info, MAX_SESSION_BYTES));
        if (read !== undefined && (best === undefined || read.updatedAt > best.updatedAt))
          best = { folder, updatedAt: read.updatedAt };
      }
    }
    return best?.folder;
  };
  const mask = async (entry: MessageEntry): Promise<MessageEntry> =>
    await kernel.redaction.read(async scope => ({ ...entry, text: await asyncMask(scope)(entry.text) }));
  const entriesOf = async (ferret: FerretId): Promise<readonly MessageEntry[]> => {
    const folder = await newest(ferret);
    if (folder === undefined) return [];
    const root = kernel.roots.root('agent-homes', { ferret, subfolder: ferret });
    const text = await root.readText(place(root, `${folder}/messages.jsonl`), MAX_MESSAGES_BYTES);
    return await Promise.all(messageEntries(decodeMessages(text)).map(entry => mask(entry)));
  };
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
    transcript: {
      read: async (ferret: FerretId, after?: string, limit?: number) => await reader(ferret).read(after, limit),
      find: async (ferret: FerretId, id: string) => await reader(ferret).find(id),
      follow: (ferret: FerretId, signal: AbortSignal) => reader(ferret).follow(signal),
    },
  };
}
