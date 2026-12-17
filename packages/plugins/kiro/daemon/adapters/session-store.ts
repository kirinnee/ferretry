import type { FerretId, KernelPorts, RedactionScope, RootHandle } from '@ferretry/kernel/contract';
import type { BoundTranscriptReader } from '@ferretry/core-ferrets/contract';
import { milliseconds } from '@ferretry/std';
import { z } from 'zod';
import { KIRO_SESSION_ID } from '../../contract/index.ts';
import {
  decodeMessages,
  type KiroSessionInfo,
  type MessageEntry,
  messageEntries,
  sessionInfo,
} from '../lib/messages.ts';

/** A long conversation is a few MB; anything over this is refused rather than read whole. */
const MAX_MESSAGES_BYTES = 64 * 1024 * 1024;
const MAX_SESSION_BYTES = 1024 * 1024;
const POLL_MS = 1000;
const SESSIONS = 'kiro/sessions';
const PLAIN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;
/** Where a launch records what it is bound to: in the ferret's private home, beside (never inside) Kiro's own `KIRO_HOME`. */
const BINDING = 'launch.json';
const MAX_BINDING_BYTES = 1024 * 1024;

/**
 * What a launch knows about its conversation. Kiro's TUI never reports its session id and takes none for a new chat, so a
 * launch records the sessions already saved (`known`) and, for a resume, the id it was told to resume (`resume`).
 */
const BindingSchema = z.object({
  resume: z.string().regex(PLAIN).optional(),
  known: z.array(z.string().regex(PLAIN)),
});
type Binding = z.output<typeof BindingSchema>;

/** The scope's sliced `textAsync` when it has one (the event loop gets a turn between slices), else its `text`. */
const asyncMask =
  (scope: RedactionScope) =>
  async (text: string): Promise<string> =>
    scope.textAsync === undefined ? scope.text(text) : await scope.textAsync(text);

/**
 * Reads Kiro's own saved conversation for a ferret: `<KIRO_HOME>/sessions/<workspace hash>/sess_<uuid>/` in the ferret's PRIVATE
 * home (`KIRO_HOME` is a sibling of `HOME` there, whatever sign-in the ferret uses), and nothing outside it.
 *
 * A home can hold several saved conversations, so the NEWEST is not the pane's: a fresh launch would read the previous chat, and
 * resuming an older one would read the newer. Reads are bound to the CURRENT launch's confirmed session instead (`bind`, called
 * as the pane is launched): the id it was told to resume, or — for a new chat — the first session saved that was not already
 * there. While that id is unknown (no launch recorded, nothing saved since it, an id nothing saved) every answer is empty,
 * never a guess.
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
  /** Every session folder in the ferret's home, whatever is (or is not yet) inside it: its folder and its name. */
  const folders = async (root: RootHandle): Promise<readonly { readonly folder: string; readonly name: string }[]> => {
    const found: { folder: string; name: string }[] = [];
    for (const workspace of await names(root, SESSIONS)) {
      // `cli` holds the prompt history, not a conversation.
      if (!PLAIN.test(workspace) || workspace === 'cli') continue;
      for (const name of await names(root, `${SESSIONS}/${workspace}`)) {
        if (!KIRO_SESSION_ID.test(name) || !name.startsWith('sess_')) continue;
        found.push({ folder: `${SESSIONS}/${workspace}/${name}`, name });
      }
    }
    return found;
  };
  /** Every READABLE session in the ferret's home: its folder, its name and what `session.json` says. */
  const saved = async (
    root: RootHandle,
  ): Promise<readonly { readonly folder: string; readonly name: string; readonly info: KiroSessionInfo }[]> => {
    const found: { folder: string; name: string; info: KiroSessionInfo }[] = [];
    for (const { folder, name } of await folders(root)) {
      const info = await fileAt(root, `${folder}/session.json`);
      const messages = await fileAt(root, `${folder}/messages.jsonl`);
      if (info === undefined || messages === undefined) continue;
      const read = sessionInfo(await root.readText(info, MAX_SESSION_BYTES));
      if (read !== undefined) found.push({ folder, name, info: read });
    }
    return found;
  };
  const bindingOf = async (root: RootHandle): Promise<Binding | undefined> => {
    const at = await fileAt(root, BINDING);
    if (at === undefined) return undefined;
    try {
      return BindingSchema.parse(JSON.parse(await root.readText(at, MAX_BINDING_BYTES)));
    } catch {
      return undefined;
    }
  };
  /** The `messages.jsonl` folder of the session THIS launch is in, or `undefined` while that is not known. */
  const current = async (ferret: FerretId): Promise<string | undefined> => {
    if (!PLAIN.test(ferret)) return undefined;
    const root = kernel.roots.root('agent-homes', { ferret, subfolder: ferret });
    const binding = await bindingOf(root);
    if (binding === undefined) return undefined;
    const sessions = await saved(root);
    if (binding.resume !== undefined) {
      const id = binding.resume;
      return sessions.find(session => session.name === id || session.name === `sess_${id}`)?.folder;
    }
    const known = new Set(binding.known);
    // The first one saved since the launch: a later one (a `/new`) never takes the pane's place.
    return sessions
      .filter(session => !known.has(session.name))
      .reduce<(typeof sessions)[number] | undefined>(
        (first, session) => (first === undefined || session.info.createdAt < first.info.createdAt ? session : first),
        undefined,
      )?.folder;
  };
  const mask = async (entry: MessageEntry): Promise<MessageEntry> =>
    await kernel.redaction.read(async scope => ({ ...entry, text: await asyncMask(scope)(entry.text) }));
  const entriesOf = async (ferret: FerretId): Promise<readonly MessageEntry[]> => {
    const folder = await current(ferret);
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
  /** Records what a launch of this ferret is bound to (see above); a later launch replaces it. */
  const bind = async (ferret: FerretId, resume?: string): Promise<void> => {
    if (!PLAIN.test(ferret)) throw new Error('The Kiro session could not be placed');
    const root = kernel.roots.root('agent-homes', { ferret, subfolder: ferret });
    // Every folder counts, readable or not: one whose files are still being written is the previous chat's, never the pane's.
    const known = (await folders(root)).map(session => session.name);
    const binding: Binding = { ...(resume === undefined ? {} : { resume }), known };
    await root.writeText(place(root, BINDING), JSON.stringify(binding), { mode: 0o600 });
  };
  return {
    bind,
    transcript: {
      read: async (ferret: FerretId, after?: string, limit?: number) => await reader(ferret).read(after, limit),
      find: async (ferret: FerretId, id: string) => await reader(ferret).find(id),
      follow: (ferret: FerretId, signal: AbortSignal) => reader(ferret).follow(signal),
    },
  };
}
