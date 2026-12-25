import { createHash } from 'node:crypto';
import type {
  HarnessInnerAgents,
  HarnessTranscriptBytes,
  HarnessTranscriptStamp,
  HarnessTranscriptTail,
  TranscriptEntry,
  TranscriptReader,
} from '@ferretry/core-ferrets/contract';
import { openTranscriptBytes } from '@ferretry/core-ferrets/contract';
import { MAX_ROOT_WINDOW_BYTES } from '@ferretry/kernel/contract';
import type { FencedPath, FerretId, RootHandle, RootStat } from '@ferretry/kernel/contract';
import { type Instant, milliseconds, type ReplyTurn, replyTurnOf } from '@ferretry/std';
import { claudeTranscriptPath, isConversationId } from '../../lib/harness/claude-path.ts';
import { HOME_FILES } from '../../lib/harness/launch.ts';
import { type InnerFileMemo, readInnerAgents } from '../../lib/harness/inner-agents.ts';
import { scratchFolderOf } from '../../lib/harness/scratch-folder.ts';
import { parseEntries, parseReplyEntries } from '../../lib/harness/transcript.ts';
import {
  advanceCursor,
  advanceFrom,
  canAdvance,
  openCursor,
  type TailCursor,
  windowRecords,
} from '../../lib/harness/transcript-cursor.ts';
import { type ClaudeCore, claudeHome, FIRST_RECORDS_BYTES, type Serves } from './core.ts';

const MAX_TRANSCRIPT_BYTES = 8 * 1024 * 1024;
/** How much of the end of a transcript one tail read takes: a turn's records are near the end. */
const TAIL_READ_BYTES = 512 * 1024;
/** How many ferrets' tail cursors are kept (each holds at most one window's records). */
const MAX_CURSORS = 256;
/** How much of the START of a transcript is read for the environment Claude states there (a line carries its rendered text, so it is long). */
const SCRATCH_HEAD_BYTES = 256 * 1024;

/** Which transcript file a ferret's conversation names, kept for {@link BINDING_MS} so the proof is not redone on every look. */
interface Binding {
  readonly home: RootHandle;
  readonly file: FencedPath;
  readonly at: number;
}
const BINDINGS = new WeakMap<ClaudeCore, Map<FerretId, Binding>>();
/** The most ferrets' bindings kept per core. */
const MAX_BINDINGS = 512;
/**
 * How long the conversation a ferret's home names (the id and the folder it was started in: the proof of WHICH file is
 * the ferret's) is taken as unchanged. The turn watch, the live readout and the conversation reader each ask for the
 * transcript several times a tick, and every ask read the home's identity file and walked the root again. The file's own
 * stat is NEVER taken from the memory: a transcript that was removed, or replaced by anything but a plain file, is
 * answered afresh at once, so only a conversation CHANGE (a restart under another id) can be seen up to this late.
 */
const BINDING_MS = 2_000;

/** The exact transcript of the assigned id in its encoded cwd, including after a daemon restart; never one found by guessing. */
async function transcriptFile(
  core: ClaudeCore,
  ferret: FerretId,
): Promise<{ readonly home: RootHandle; readonly file: FencedPath; readonly stat: RootStat } | undefined> {
  const bindings = BINDINGS.get(core) ?? new Map<FerretId, Binding>();
  BINDINGS.set(core, bindings);
  const now = core.deps.clock.nowMs();
  const bound = bindings.get(ferret);
  if (bound !== undefined && now - bound.at >= 0 && now - bound.at < BINDING_MS) {
    const stat = await bound.home.stat(bound.file).catch(() => undefined);
    if (stat?.kind === 'file') return { home: bound.home, file: bound.file, stat };
  }
  bindings.delete(ferret);
  const found = await resolveTranscriptFile(core, ferret);
  if (found !== undefined) {
    bindings.set(ferret, { home: found.home, file: found.file, at: now });
    for (const oldest of bindings.keys()) {
      if (bindings.size <= MAX_BINDINGS) break;
      bindings.delete(oldest);
    }
  }
  return found;
}

/**
 * Forgets which file a ferret's transcript was last bound to. A relaunch that resumes ANOTHER conversation (a move onto another
 * Claude account resumes a copy under a fresh id) must be read at the new file at once: the 2 s memory would otherwise keep
 * answering from the old one, so a send made right after the move would be typed, never seen and typed again.
 */
export function forgetTranscriptBinding(core: ClaudeCore, ferret: FerretId): void {
  BINDINGS.get(core)?.delete(ferret);
}

/** What a ferret's home records of its conversation: the id, the folder it was started in, and the project folder Claude keyed it by. */
export interface HomeConversation {
  readonly id: string;
  readonly cwd: string;
  readonly project?: string;
}

/** The conversation the ferret's home names (`HOME_FILES.conversation`), or `undefined` when it names none Ferretry can read. */
export async function homeConversation(home: RootHandle): Promise<HomeConversation | undefined> {
  const binding = home.resolve(HOME_FILES.conversation);
  if (!binding.ok) return undefined;
  let identity: unknown;
  try {
    identity = JSON.parse(await home.readText(binding.value, FIRST_RECORDS_BYTES));
  } catch {
    return undefined;
  }
  if (typeof identity !== 'object' || identity === null) return undefined;
  const { format, id, cwd, project } = identity as { format?: unknown; id?: unknown; cwd?: unknown; project?: unknown };
  if (format !== 1 || !isConversationId(id) || typeof cwd !== 'string' || !cwd.startsWith('/')) return undefined;
  return { id, cwd, ...(typeof project === 'string' ? { project } : {}) };
}

/**
 * The root a ferret's transcripts are read through. `projects` is a link to the shared pool in a pooled home: the root
 * never follows a link out, so the transcript is read through the pool's own handle at the same relative path.
 */
export async function projectsRoot(core: ClaudeCore, home: RootHandle): Promise<RootHandle> {
  const projects = home.resolve('projects');
  const pooled = projects.ok && (await home.lstat(projects.value))?.kind === 'symlink';
  return pooled ? core.deps.roots.historyPool() : home;
}

/** The conversations the OTHER Claude ferrets of this machine are bound to (their homes name them), or none known. */
async function heldByOthers(core: ClaudeCore, ferret: FerretId): Promise<ReadonlySet<string>> {
  const held = new Set<string>();
  try {
    const homes = core.deps.roots.root('agent-homes');
    const top = homes.resolve('.');
    if (!top.ok) return held;
    for (const name of await homes.list(top.value).catch(() => [] as readonly string[])) {
      if (name === ferret) continue;
      const named = await homeConversation(core.deps.roots.root('agent-homes', { subfolder: name })).catch(
        () => undefined,
      );
      if (named !== undefined) held.add(named.id);
    }
  } catch {
    // Nobody is known to hold anything: every other file counts (the careful side).
  }
  return held;
}

/**
 * The conversations in this ferret's own conversation folder, other than the one it is bound to, written since `since` and held
 * by no OTHER Claude ferret's home: after a `/clear` Claude writes the new conversation THERE, and the bound file never shows a
 * message sent after it. ONE listing (names and times together; a thousand old files cost the same call). The homes of the other
 * ferrets are read only when a newer file was found. A look that cannot be made THROWS (no home record, a folder that cannot be
 * listed, a time that is not one): an empty answer is proof and a doubt is not.
 *
 * Any other ferret's home counts, running or not: a file an ENDED ferret's home still names (a `/resume` onto it) is left out
 * as "held", which the caller reads as nothing newer. That is the known gap of this look; Ferrets alone knows who runs.
 */
async function newerConversations(core: ClaudeCore, ferret: FerretId, since: Instant): Promise<readonly string[]> {
  const from = Date.parse(since);
  if (!Number.isFinite(from)) throw new Error('the instant to look from is not a time');
  const home = claudeHome(core, ferret);
  const named = await homeConversation(home);
  if (named === undefined) throw new Error('the ferret’s home names no conversation, so no other can be looked for');
  const root = await projectsRoot(core, home);
  const relative = claudeTranscriptPath(named.cwd, named.id, named.project);
  const dir = root.resolve(relative.slice(0, relative.lastIndexOf('/')));
  if (!dir.ok) throw new Error('the conversation folder is not inside the ferret’s project folder');
  const newer: string[] = [];
  for (const entry of await root.entries(dir.value, { strict: true })) {
    if (!entry.name.endsWith('.jsonl') || entry.kind !== 'file') continue;
    const id = entry.name.slice(0, -'.jsonl'.length);
    if (!isConversationId(id) || id === named.id) continue;
    const at = Date.parse(entry.modified);
    if (!Number.isFinite(at)) throw new Error('the time of a conversation file cannot be read');
    if (at >= from) newer.push(id);
  }
  if (newer.length === 0) return [];
  const held = await heldByOthers(core, ferret);
  return newer.filter(id => !held.has(id)).sort();
}

export async function resolveTranscriptFile(
  core: ClaudeCore,
  ferret: FerretId,
): Promise<
  | { readonly home: RootHandle; readonly file: FencedPath; readonly stat: RootStat; readonly conversation: string }
  | undefined
> {
  const home = claudeHome(core, ferret);
  const named = await homeConversation(home);
  if (named === undefined) return undefined;
  const root = await projectsRoot(core, home);
  const file = root.resolve(claudeTranscriptPath(named.cwd, named.id, named.project));
  if (!file.ok) return undefined;
  const stat = await root.stat(file.value);
  if (stat?.kind !== 'file') return undefined;
  return { home: root, file: file.value, stat, conversation: named.id };
}

/** Read only the assigned id in its encoded cwd, including after a daemon restart. */
export async function transcriptText(core: ClaudeCore, ferret: FerretId): Promise<string | undefined> {
  const found = await transcriptFile(core, ferret);
  return found === undefined
    ? undefined
    : await found.home.readText(found.file, MAX_TRANSCRIPT_BYTES, { allowTruncated: true });
}

/**
 * The NEWEST part of the transcript, up to `MAX_TRANSCRIPT_BYTES`, as entries already masked. A long conversation's
 * newest turns are the ones that matter (a delivered send, the turn in progress), so a file larger than the window is
 * read from its END, never its start. The window's first line is dropped unless the byte before it ends a record (it is
 * the end of a record whose start is outside the window); `cut` says the window does not start the file.
 */
async function window(
  core: ClaudeCore,
  ferret: FerretId,
): Promise<{ readonly entries: readonly TranscriptEntry[]; readonly cut: boolean }> {
  const found = await transcriptFile(core, ferret);
  if (found === undefined) return { entries: [], cut: false };
  const start = Math.max(0, found.stat.size - MAX_TRANSCRIPT_BYTES);
  const cut = start > 0;
  // One byte BEFORE a cut window tells whether it begins on a record boundary.
  const from = cut ? start - 1 : 0;
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (from + total < found.stat.size) {
    const length = Math.min(MAX_ROOT_WINDOW_BYTES, found.stat.size - from - total);
    const chunk = await found.home.readBytes(found.file, { offset: from + total, length });
    if (chunk.byteLength === 0) break;
    chunks.push(chunk);
    total += chunk.byteLength;
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  let keep = 0;
  if (cut) {
    const newline = bytes.indexOf(0x0a);
    // No newline at all: the window is the middle of one record, and nothing in it is complete.
    keep = newline < 0 ? bytes.length : bytes[0] === 0x0a ? 1 : newline + 1;
  }
  // The same record gets the same id in a whole read and in a cut one: an id that has none of its own is its byte offset
  // IN THE FILE (`from + keep` is where these bytes begin in it), not a place within whatever window was read.
  // Each text through the scope's sliced `textAsync` (one reaches the window, 8 MiB), else its `text`.
  const entries = await core.deps.redaction.read(async scope => {
    const masked: TranscriptEntry[] = [];
    for (const entry of parseEntries(bytes.subarray(keep), from + keep)) {
      const text = entry.text;
      masked.push(
        text === undefined
          ? entry
          : { ...entry, text: scope.textAsync === undefined ? scope.text(text) : await scope.textAsync(text) },
      );
    }
    return masked;
  });
  return { entries, cut };
}

/** Entries, already masked when they leave the reader. */
async function entries(core: ClaudeCore, ferret: FerretId): Promise<readonly TranscriptEntry[]> {
  return (await window(core, ferret)).entries;
}

// The 1 s poll on the injected clock IS the chosen design for following a transcript (britnee ruling, 2026-11-16);
// it is not a stand-in for a directory watch.
async function* follow(core: ClaudeCore, ferret: FerretId, signal: AbortSignal): AsyncIterable<TranscriptEntry> {
  const seen = new Set<string>();
  while (!signal.aborted) {
    for (const entry of await entries(core, ferret)) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      yield entry;
    }
    await core.deps.clock.sleep(milliseconds(1_000), signal).catch(() => undefined);
  }
}

/** How much of a reply's front a turn's newest reply keeps, masked: only its first sixty letters and digits are ever compared. */
const REPLY_FRONT_CHARS = 400;

/** The turn summary a ferret's transcript last gave, for the stamp (file, size, mtime) it was read at. */
interface HeldTurn {
  readonly stamp: string;
  readonly turn: ReplyTurn | undefined;
}
const TURNS = new WeakMap<ClaudeCore, Map<FerretId, HeldTurn>>();
/** The most ferrets' turn summaries kept per core. */
const MAX_TURNS = 256;

/**
 * Where the ferret's newest turn stands in its transcript: the turn's user message (its instant names the turn), how many
 * replies with words it holds, and the front of the newest one, MASKED (`docs/reply-streaming.md`: a pane draft is shown
 * only while the transcript does not hold it yet). Read from the END of the file, and read again only when the file's
 * stamp moved, so asking every 150 ms while a reply streams costs one stat. `undefined`: no transcript is proved, or its
 * newest window holds no user message.
 */
export async function replyTurn(core: ClaudeCore, ferret: FerretId): Promise<ReplyTurn | undefined> {
  const found = await transcriptFile(core, ferret);
  if (found === undefined) return undefined;
  const stamp = `${found.file}|${found.stat.size}|${found.stat.modified}`;
  const held = TURNS.get(core) ?? new Map<FerretId, HeldTurn>();
  TURNS.set(core, held);
  const kept = held.get(ferret);
  if (kept?.stamp === stamp) return kept.turn;
  // A transcript that cannot be read is a throw, which `Harness.replyDraft` reads as "no draft".
  const tail = await found.home.readTail(found.file, TAIL_READ_BYTES);
  const read = replyTurnOf(parseReplyEntries(tail.bytes));
  const recent = read?.recent;
  const turn =
    read === undefined || recent === undefined
      ? read
      : await core.deps.redaction.read(async scope => {
          const fronts: string[] = [];
          for (const reply of recent) fronts.push(await scope.text(reply.slice(0, REPLY_FRONT_CHARS)));
          return { ...read, recent: fronts, newest: read.newest === undefined ? undefined : fronts.at(-1) };
        });
  held.delete(ferret);
  held.set(ferret, { stamp, turn });
  for (const oldest of held.keys()) {
    if (held.size <= MAX_TURNS) break;
    held.delete(oldest);
  }
  return turn;
}

const sha256Hex = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

export const transcriptPart = (
  core: ClaudeCore,
): Serves<
  'scratchFolder' | 'transcript' | 'transcriptBytes' | 'transcriptStamp' | 'transcriptTail' | 'innerAgents'
> => {
  /** One cursor per ferret, the newest looks only (a ferret that is gone is dropped when its transcript no longer resolves). */
  const cursors = new Map<FerretId, TailCursor>();
  /** What each ferret's agent files showed at the last look, by file and size (see `readInnerAgents`). */
  const innerMemo = new Map<FerretId, Map<string, InnerFileMemo>>();
  const remember = (ferret: FerretId, cursor: TailCursor): void => {
    cursors.delete(ferret);
    cursors.set(ferret, cursor);
    for (const oldest of cursors.keys()) {
      if (cursors.size <= MAX_CURSORS) break;
      cursors.delete(oldest);
    }
  };
  const transcript: TranscriptReader = {
    read: async (ferret, after, limit) => {
      const all = await entries(core, ferret);
      const from = after === undefined ? 0 : all.findIndex(entry => entry.id === after) + 1;
      // An `after` this transcript no longer holds (compaction rewrote it, or it is older than the window) is a cursor
      // that is gone: nothing new, never the whole conversation again (the Codex reader answers the same).
      if (after !== undefined && from === 0) return [];
      return all.slice(from, limit === undefined ? undefined : from + limit);
    },
    readCovering: async (ferret, since) => {
      const read = await window(core, ferret);
      const first = read.entries[0];
      return {
        entries: read.entries,
        covered: !read.cut || (first !== undefined && Date.parse(first.at) <= Date.parse(since)),
      };
    },
    newerConversations: async (ferret, since) => await newerConversations(core, ferret, since),
    follow: (ferret, signal) => follow(core, ferret, signal),
    find: async (ferret, entry) => (await entries(core, ferret)).find(candidate => candidate.id === entry),
  };

  return {
    transcript,

    /**
     * The scratch folder the assigned conversation's own transcript names (`Harness.scratchFolder`): its first records, where
     * Claude states the environment, then its end, the newest statement winning. Only the conversation this ferret's home
     * names is read, never a file found by guessing.
     */
    async scratchFolder(
      ferret: FerretId,
    ): Promise<{ readonly conversation: string; readonly path: string } | undefined> {
      const found = await resolveTranscriptFile(core, ferret);
      if (found === undefined) return undefined;
      const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
      const head = await found.home
        .readBytes(found.file, { offset: 0, length: SCRATCH_HEAD_BYTES })
        .catch(() => undefined);
      const tail = await found.home.readTail(found.file, TAIL_READ_BYTES).catch(() => undefined);
      const path =
        (tail === undefined ? undefined : scratchFolderOf(decode(tail.bytes))) ??
        (head === undefined ? undefined : scratchFolderOf(decode(head)));
      return path === undefined ? undefined : { conversation: found.conversation, path };
    },

    /** One stat of the transcript this ferret's assigned conversation wrote (`Harness.transcriptStamp`). */
    async transcriptStamp(ferret: FerretId): Promise<HarnessTranscriptStamp | undefined> {
      const found = await transcriptFile(core, ferret);
      if (found === undefined) return undefined;
      return { file: found.file, size: found.stat.size, mtimeMs: Date.parse(found.stat.modified) };
    },

    /**
     * The agents this ferret's Claude started inside itself (`Harness.innerAgents`): Claude writes each to
     * `<conversation id>/subagents/agent-<id>.jsonl` beside the conversation. The folder alone proves nothing (half of them hold
     * only compaction records), and neither does an empty file: only a file with a record that carries usage counts, and the time
     * is the one written INSIDE it. One bounded look per call (`readInnerAgents`): files seen at the same size are not read again, and the look stops at the first file with usage newer than the membership.
     */
    async innerAgents(ferret: FerretId, sinceMs?: number): Promise<HarnessInnerAgents | undefined> {
      try {
        const home = claudeHome(core, ferret);
        const named = await homeConversation(home);
        if (named === undefined) return undefined;
        const root = await projectsRoot(core, home);
        const relative = `${claudeTranscriptPath(named.cwd, named.id, named.project).replace(/\.jsonl$/u, '')}/subagents`;
        const folder = root.resolve(relative);
        if (!folder.ok) return undefined;
        const memo = innerMemo.get(ferret) ?? new Map<string, InnerFileMemo>();
        innerMemo.delete(ferret);
        innerMemo.set(ferret, memo);
        for (const oldest of innerMemo.keys()) {
          if (innerMemo.size <= MAX_CURSORS) break;
          innerMemo.delete(oldest);
        }
        const file = (name: string) => root.resolve(`${relative}/${name}`);
        return await readInnerAgents(
          {
            list: async () =>
              (await root.stat(folder.value)) === undefined ? undefined : await root.list(folder.value),
            size: async name => {
              const path = file(name);
              return path.ok ? (await root.stat(path.value))?.size : undefined;
            },
            tail: async (name, bytes) => {
              const path = file(name);
              if (!path.ok) return '';
              return new TextDecoder().decode((await root.readTail(path.value, bytes)).bytes);
            },
            nowMs: () => core.deps.clock.nowMs(),
          },
          memo,
          sinceMs,
        );
      } catch {
        return { files: 0, unreadable: true };
      }
    },

    /**
     * The assigned conversation's transcript as a windowed, UNMASKED byte handle (`Harness.transcriptBytes`, G162): the
     * file `transcriptFile` proved, read in windows and re-checked for replacement on every read, with an opaque token and
     * no path. Its one consumer (Conversation's reader) masks every answer it cuts from these bytes.
     */
    async transcriptBytes(ferret: FerretId): Promise<HarnessTranscriptBytes | undefined> {
      try {
        const found = await transcriptFile(core, ferret);
        return found === undefined
          ? undefined
          : await openTranscriptBytes(found.home, found.file, 'claude', sha256Hex, { clock: core.deps.clock });
      } catch {
        // A transcript the root refuses (a link put where the file was, a fence it cannot pass) is no proved transcript:
        // none is offered, and the root's refusal is not passed on.
        return undefined;
      }
    },

    /**
     * The newest `limit` records of that transcript, without their text (`Harness.transcriptTail`). A transcript that
     * only grew since the last look is read from where that look ended (only the new bytes are read and parsed); a first
     * look, a smaller file or another file reads the last window whole. The answer is the same either way.
     */
    async transcriptTail(ferret: FerretId, limit: number): Promise<HarnessTranscriptTail> {
      const found = await transcriptFile(core, ferret);
      if (found === undefined) {
        cursors.delete(ferret);
        return { kind: 'unresolved' };
      }
      const identity = await found.home
        .fileIdentity(found.file)
        .then(named => (named === undefined ? undefined : `${named.device}:${named.inode}`))
        .catch(() => undefined);
      const kept = cursors.get(ferret);
      let cursor: TailCursor | undefined;
      if (kept !== undefined && identity !== undefined && canAdvance(kept, identity, found.stat.size)) {
        const from = advanceFrom(kept);
        const length = found.stat.size - from;
        const bytes =
          length <= 0
            ? new Uint8Array(0)
            : await found.home.readBytes(found.file, { offset: from, length }).catch(() => undefined);
        cursor = bytes === undefined ? undefined : advanceCursor(kept, bytes, found.stat.size);
      }
      if (cursor === undefined) {
        const tail = await found.home.readTail(found.file, TAIL_READ_BYTES).catch(() => undefined);
        if (tail === undefined) {
          cursors.delete(ferret);
          return { kind: 'unreadable' };
        }
        cursor = openCursor(identity ?? '', tail.bytes, tail.size, TAIL_READ_BYTES);
      }
      // A file with no identity is never advanced: the next look reads it whole again.
      if (identity === undefined) cursors.delete(ferret);
      else remember(ferret, cursor);
      // A window that reads no message, work or turn boundary whole cannot say where the turn stands (see
      // `markCutWindow`); the window is never widened: one wider parse is a synchronous slice on the daemon's main thread
      // (ruling #44).
      return { kind: 'read', records: windowRecords(cursor, limit) };
    },
  };
};
