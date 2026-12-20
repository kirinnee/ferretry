import type { FerretId, KernelPorts, RedactionScope, RootHandle } from '@ferretry/kernel/contract';
import type { BoundTranscriptReader } from '@ferretry/core-ferrets/contract';
import { milliseconds } from '@ferretry/std';
import { z } from 'zod';
import { KIRO_SESSION_ID } from '../../contract/index.ts';
import { decodeMessages, type MessageEntry, messageEntries, sessionInfo } from '../lib/messages.ts';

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
 * What a LAUNCH knows about its conversation. Kiro's TUI never reports its session id and takes none for a new chat, so a launch
 * records the folder it runs in, the sessions already saved (`known`) and, for a resume, the id it was told to resume. The first
 * session that proves it is this launch's (see `current`) is PINNED here (`session`: its folder), and from then on that folder
 * is read directly, so a later chat can never take its place.
 */
const BindingSchema = z.object({
  folder: z.string().min(1),
  /** Which launch this record is: a pin is written only to the record of the SAME launch (a later launch has a different one). */
  launch: z.string().min(1).optional(),
  resume: z.string().regex(PLAIN).optional(),
  known: z.array(z.string().regex(PLAIN)),
  session: z
    .string()
    .regex(/^kiro\/sessions\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u)
    .optional(),
});
export type KiroBinding = z.output<typeof BindingSchema>;

/** The scope's sliced `textAsync` when it has one (the event loop gets a turn between slices), else its `text`. */
const asyncMask =
  (scope: RedactionScope) =>
  async (text: string): Promise<string> =>
    scope.textAsync === undefined ? scope.text(text) : await scope.textAsync(text);

/**
 * Reads Kiro's own saved conversation for a ferret: `<KIRO_HOME>/sessions/<workspace hash>/sess_<uuid>/` in the ferret's PRIVATE
 * home (`KIRO_HOME` is a sibling of `HOME` there, whatever sign-in the ferret uses), and nothing outside it.
 *
 * A home can hold several saved conversations, so the NEWEST is not the pane's: reads are bound to the CURRENT launch instead
 * (`prepare` before the pane starts, `commit` once the runner says it started). The conversation is the session the launch was
 * told to resume or — for a new chat — the first one saved since it that is PROVEN to be this launch's: its `session.json` names
 * the launch's folder and the very id of its own folder, and no earlier unknown session is still half written. Once proven it is
 * pinned and read directly. While that is not known every answer is empty, never a guess.
 */
export function sessionStore(kernel: Pick<KernelPorts, 'roots' | 'clock' | 'redaction'>) {
  const place = (root: RootHandle, relative: string) => {
    const at = root.resolve(relative);
    if (!at.ok) throw new Error('The Kiro session could not be placed');
    return at.value;
  };
  const homeOf = (ferret: FerretId): RootHandle => {
    if (!PLAIN.test(ferret)) throw new Error('The Kiro session could not be placed');
    return kernel.roots.root('agent-homes', { ferret, subfolder: ferret });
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
  const sameFolder = (a: string, b: string) => a.replace(/\/+$/u, '') === b.replace(/\/+$/u, '');
  /**
   * What ONE session says about itself: `ours` when its `session.json` names this launch's folder and its own folder's id;
   * `other` when it is readable and is someone else's (or unreadable for a reason that will not change: refused as too large);
   * `pending` while its `session.json` is not there or not whole yet.
   */
  const judge = async (
    root: RootHandle,
    entry: { readonly folder: string; readonly name: string },
    launched: string,
  ): Promise<{ readonly verdict: 'ours' | 'other' | 'pending'; readonly createdAt?: number }> => {
    const file = await fileAt(root, `${entry.folder}/session.json`);
    if (file === undefined) return { verdict: 'pending' };
    let text: string;
    try {
      text = await root.readText(file, MAX_SESSION_BYTES);
    } catch {
      return { verdict: 'other' };
    }
    const info = sessionInfo(text);
    if (info === undefined) return { verdict: 'pending' };
    return info.id === entry.name && info.workspaces.some(path => sameFolder(path, launched))
      ? { verdict: 'ours', createdAt: info.createdAt }
      : { verdict: 'other' };
  };
  const bindingOf = async (root: RootHandle): Promise<KiroBinding | undefined> => {
    const at = await fileAt(root, BINDING);
    if (at === undefined) return undefined;
    try {
      return BindingSchema.parse(JSON.parse(await root.readText(at, MAX_BINDING_BYTES)));
    } catch {
      return undefined;
    }
  };
  /**
   * One queue per ferret for every write of its binding (a pin and a commit), so a pin's look-then-write can never straddle a commit.
   * A read that proved a session for a launch that has since been replaced pins nothing and answers nothing.
   */
  const queues = new Map<string, Promise<unknown>>();
  const serial = <T>(ferret: FerretId, work: () => Promise<T>): Promise<T> => {
    const run = (queues.get(ferret) ?? Promise.resolve()).then(work, work);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    queues.set(ferret, tail);
    void tail.then(() => {
      if (queues.get(ferret) === tail) queues.delete(ferret);
    });
    return run;
  };
  const pin = async (
    ferret: FerretId,
    root: RootHandle,
    seen: KiroBinding,
    found: string,
  ): Promise<string | undefined> =>
    await serial(ferret, async () => {
      const live = await bindingOf(root);
      if (live === undefined || live.launch !== seen.launch) return undefined;
      if (live.session !== undefined) return live.session;
      await root.writeText(place(root, BINDING), JSON.stringify({ ...live, session: found }), { mode: 0o600 });
      return found;
    });
  /** The folder of the session THIS launch is in, or `undefined` while that is not proven. Pins it the moment it is. */
  const current = async (ferret: FerretId): Promise<string | undefined> => {
    if (!PLAIN.test(ferret)) return undefined;
    const root = homeOf(ferret);
    const binding = await bindingOf(root);
    if (binding === undefined) return undefined;
    if (binding.session !== undefined) return binding.session;
    const all = await folders(root);
    let found: string | undefined;
    if (binding.resume !== undefined) {
      // A resume names its session: only that folder is looked at, so no other session's files can refuse or change it.
      const id = binding.resume;
      const entry = all.find(session => session.name === id || session.name === `sess_${id}`);
      if (entry !== undefined && (await judge(root, entry, binding.folder)).verdict === 'ours') found = entry.folder;
    } else {
      const known = new Set(binding.known);
      let first: { readonly folder: string; readonly createdAt: number } | undefined;
      let waiting = false;
      for (const entry of all) {
        if (known.has(entry.name)) continue;
        const judged = await judge(root, entry, binding.folder);
        if (judged.verdict === 'pending') waiting = true;
        else if (judged.verdict === 'ours' && (first === undefined || (judged.createdAt ?? 0) < first.createdAt))
          first = { folder: entry.folder, createdAt: judged.createdAt ?? 0 };
      }
      // An earlier chat still being written may be the pane's: wait for it rather than serve a later one.
      if (!waiting) found = first?.folder;
    }
    if (found === undefined) return undefined;
    return await pin(ferret, root, binding, found);
  };
  const mask = async (entry: MessageEntry): Promise<MessageEntry> =>
    await kernel.redaction.read(async scope => ({ ...entry, text: await asyncMask(scope)(entry.text) }));
  const entriesOf = async (ferret: FerretId): Promise<readonly MessageEntry[]> => {
    const folder = await current(ferret);
    if (folder === undefined) return [];
    const root = homeOf(ferret);
    const file = await fileAt(root, `${folder}/messages.jsonl`);
    if (file === undefined) return [];
    const text = await root.readText(file, MAX_MESSAGES_BYTES);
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
  /**
   * What a launch of this ferret in `folder` will be bound to: the sessions saved right now (every folder counts, readable or not:
   * one whose files are still being written is the previous chat's, never the pane's). Writes NOTHING: the binding the ferret has
   * stays in force until `commit`, so a start that fails leaves the visible history where it was.
   */
  const prepare = async (ferret: FerretId, folder: string, resume?: string): Promise<KiroBinding> => {
    const known = (await folders(homeOf(ferret))).map(session => session.name);
    return { folder, launch: crypto.randomUUID(), ...(resume === undefined ? {} : { resume }), known };
  };
  /** Makes a prepared binding the ferret's own, once the runner has started it; a later launch replaces it. */
  const commit = async (ferret: FerretId, binding: KiroBinding): Promise<void> => {
    const root = homeOf(ferret);
    await serial(
      ferret,
      async () => await root.writeText(place(root, BINDING), JSON.stringify(binding), { mode: 0o600 }),
    );
  };
  /** Whether a pane launch of this ferret has been committed: the ferret is on the pane route, whatever else is running. */
  const bound = async (ferret: FerretId): Promise<boolean> => (await bindingOf(homeOf(ferret))) !== undefined;
  /**
   * One stat of the `messages.jsonl` this ferret's CURRENT launch is in (the file the Tail's roster reads). It asks the same
   * `current` every transcript read asks, so it pins the session the moment it is proven and never names a guess: `undefined`
   * while that is not proven (no binding, an ACP ferret, a session still being written) or when the file is not a plain file.
   * Never rejects.
   */
  const stamp = async (
    ferret: FerretId,
  ): Promise<{ readonly file: string; readonly size: number; readonly mtimeMs: number } | undefined> => {
    try {
      const folder = await current(ferret);
      if (folder === undefined) return undefined;
      const root = homeOf(ferret);
      const at = place(root, `${folder}/messages.jsonl`);
      const stat = await root.lstat(at);
      if (stat?.kind !== 'file') return undefined;
      return { file: at, size: stat.size, mtimeMs: Date.parse(stat.modified) };
    } catch {
      return undefined;
    }
  };
  return {
    prepare,
    commit,
    bound,
    stamp,
    transcript: {
      read: async (ferret: FerretId, after?: string, limit?: number) => await reader(ferret).read(after, limit),
      find: async (ferret: FerretId, id: string) => await reader(ferret).find(id),
      follow: (ferret: FerretId, signal: AbortSignal) => reader(ferret).follow(signal),
    },
  };
}
