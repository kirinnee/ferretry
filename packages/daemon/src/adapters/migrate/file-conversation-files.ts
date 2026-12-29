import { randomUUID } from 'node:crypto';
import { chmod, copyFile, type FileHandle, mkdir, open, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { Harness } from '@ferretry/protocol';
import { z } from 'zod';
import type { ClaudeAccount, ConversationFilesPort, PriorConversation } from '../../lib/migrate/conversation-carry.ts';
import { claudeProjectDirectory } from '../../lib/session/transcript/claude-path.ts';
import type { CodexRolloutIndex } from '../../lib/session/transcript/index.ts';

/**
 * How many of a folder's newest transcripts the repair reads. A project folder a person has worked
 * in for months holds hundreds; the conversation a broken Restart left behind is among the newest.
 */
const NEWEST = 64;

/**
 * The transcripts a migration carries between logins, on disk.
 *
 * THE COPY IS ATOMIC, through a temporary file beside the target, because the harness that is about to
 * resume the conversation reads this file first: a torn copy is a conversation that resumes with its
 * newest turns missing. It REPLACES an older copy, which is what a session moved away and back again
 * finds there — the conversation went on growing in the other home.
 *
 * A COPY, NEVER A LINK. A hard link would make both logins append to one file, and the login a
 * session left would then hold a conversation it never had.
 */
export class FileConversationFiles implements ConversationFilesPort {
  constructor(
    private readonly rollouts: CodexRolloutIndex,
    private readonly uniqueId: () => string = randomUUID,
  ) {}

  async written(file: string): Promise<boolean> {
    return await stat(file)
      .then(info => info.isFile())
      .catch(() => false);
  }

  async copy(from: string, to: string): Promise<void> {
    await mkdir(dirname(to), { recursive: true, mode: 0o700 });
    const temporary = join(dirname(to), `.${basename(to)}.${this.uniqueId()}.tmp`);
    try {
      await copyFile(from, temporary);
      await chmod(temporary, 0o600);
      await rename(temporary, to);
    } catch (failure) {
      await rm(temporary, { force: true });
      throw failure;
    }
  }

  /**
   * The whole file, or `undefined` when it is missing, unreadable or larger than `maxBytes`. Never a
   * prefix: a transcript cut short would be converted without its newest turns, which are the ones
   * that matter most.
   */
  async read(file: string, maxBytes: number): Promise<string | undefined> {
    const handle = await open(file, 'r').catch(() => undefined);
    if (handle === undefined) return undefined;
    try {
      const { size } = await handle.stat();
      if (size > maxBytes) return undefined;
      const buffer = new Uint8Array(size);
      const { bytesRead } = await handle.read(buffer, 0, size, 0);
      return new TextDecoder().decode(buffer.subarray(0, bytesRead));
    } catch {
      return undefined;
    } finally {
      await handle.close();
    }
  }

  /** Atomic like {@link copy}: the harness about to resume this file must never see half of it. */
  async write(file: string, data: string | Uint8Array): Promise<void> {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const temporary = join(dirname(file), `.${basename(file)}.${this.uniqueId()}.tmp`);
    try {
      await writeFile(temporary, data, { mode: 0o600 });
      await rename(temporary, file);
    } catch (failure) {
      await rm(temporary, { force: true });
      throw failure;
    }
  }

  async marks(file: string): Promise<readonly ClaudeAccount[]> {
    const handle = await open(file, 'r').catch(() => undefined);
    if (handle === undefined) return [];
    try {
      return await markLines(handle).catch(() => []);
    } finally {
      await handle.close();
    }
  }

  async account(home: string): Promise<ClaudeAccount | undefined> {
    const text = await this.read(join(home, CLAUDE_ACCOUNT_FILE), CLAUDE_ACCOUNT_MAX_BYTES);
    return AccountDocumentSchema.safeParse(json(text ?? '')).data?.oauthAccount;
  }

  /**
   * Whether `text` stands in ANOTHER conversation of this one's folder, written since `sinceMs`, that came from this one: Claude went
   * on in a copy or after a `/clear`, and the message arrived, only not in the file the daemon reads.
   *
   * Claude names the conversation it came from among the first records (`derived-from`, and `forkedFrom` before that). Many ferrets
   * keep their conversations in one folder, so that is looked for FIRST, in the first megabyte: the others are not read any further.
   */
  async arrivedBeside(file: string, text: string, sinceMs: number): Promise<boolean> {
    const folder = dirname(file);
    const id = basename(file, '.jsonl');
    const origins = [`"id":"${id}"`, `"forkedFrom":{"sessionId":"${id}"`];
    // One row of it, as JSON holds it: a transcript is JSON, and the harness may keep the rows apart.
    const row = text.split('\n').find(line => line.trim() !== '') ?? '';
    const needle = JSON.stringify(row.trim()).slice(1, -1);
    if (needle === '') return false;
    for (const name of await readdir(folder).catch(() => [])) {
      const beside = join(folder, name);
      if (beside === file || !name.endsWith('.jsonl') || (await modified(beside)) < sinceMs) continue;
      for (const origin of origins)
        if ((await mentions(beside, origin, MENTION_CHUNK_BYTES)) && (await mentions(beside, needle))) return true;
    }
    return false;
  }

  async prior(harness: Harness, home: string, cwd: string, needle: string): Promise<readonly PriorConversation[]> {
    return harness === 'claude' ? await this.claude(home, cwd, needle) : await this.codex(home, needle);
  }

  /** Claude keeps one `<id>.jsonl` per conversation in the working directory's project folder. */
  private async claude(home: string, cwd: string, needle: string): Promise<readonly PriorConversation[]> {
    const folder = join(home, 'projects', claudeProjectDirectory(cwd));
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
    const files = await Promise.all(
      entries
        .filter(entry => entry.isFile() && entry.name.endsWith('.jsonl'))
        .map(async entry => {
          const file = join(folder, entry.name);
          return { file, id: entry.name.slice(0, -'.jsonl'.length), modifiedMs: await modified(file) };
        }),
    );
    const newest = files.toSorted((left, right) => right.modifiedMs - left.modifiedMs).slice(0, NEWEST);
    return await Promise.all(
      newest.map(async found => ({ ...found, mentionsSession: await mentions(found.file, needle) })),
    );
  }

  /** Codex: the rollout index already answers which rollouts carry the session's directory. */
  private async codex(home: string, needle: string): Promise<readonly PriorConversation[]> {
    const candidates = await this.rollouts.candidates(home, needle);
    return await Promise.all(
      candidates.map(async candidate => ({
        id: candidate.id,
        file: candidate.file,
        modifiedMs: await modified(candidate.file),
        mentionsSession: candidate.correlated,
      })),
    );
  }
}

/** Where Claude keeps the account of a login, inside its home. */
const CLAUDE_ACCOUNT_FILE = '.claude.json';
/** It also holds every project's settings, so it grows; past this it is not read. */
const CLAUDE_ACCOUNT_MAX_BYTES = 64 * 1024 * 1024;
const AccountSchema = z.object({ accountUuid: z.string(), organizationUuid: z.string() });
const AccountDocumentSchema = z.object({ oauthAccount: AccountSchema });
const MarkSchema = AccountSchema.extend({ type: z.literal('session-owner') });
const MARK = Buffer.from('"session-owner"', 'utf8');
/** A mark is a few hundred bytes; a longer row that quotes the word is somebody's message. */
const MARK_MAX_BYTES = 64 * 1024;
const NEWLINE = 0x0a;

function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Claude's own marks in a transcript, a chunk at a time: the file can be hundreds of megabytes. */
async function markLines(handle: FileHandle): Promise<readonly ClaudeAccount[]> {
  const found: ClaudeAccount[] = [];
  const chunk = Buffer.allocUnsafe(MENTION_CHUNK_BYTES + MARK_MAX_BYTES);
  let carried = 0;
  let position = 0;
  for (;;) {
    const { bytesRead } = await handle.read(chunk, carried, MENTION_CHUNK_BYTES, position);
    const held = chunk.subarray(0, carried + bytesRead);
    // The last row may go on in the next chunk, unless this is the end.
    const whole = bytesRead === 0 ? held.length : held.lastIndexOf(NEWLINE) + 1;
    for (let at = held.indexOf(MARK); at !== -1 && at < whole; ) {
      const start = held.lastIndexOf(NEWLINE, at) + 1;
      const newline = held.indexOf(NEWLINE, at);
      const end = newline === -1 ? held.length : newline;
      const row = held.subarray(start, end);
      const mark = MarkSchema.safeParse(json(row.toString('utf8')));
      if (mark.success)
        found.push({ accountUuid: mark.data.accountUuid, organizationUuid: mark.data.organizationUuid });
      at = held.indexOf(MARK, end);
    }
    if (bytesRead === 0) return found;
    // A longer rest cannot be a mark; its tail does not parse and is passed over.
    const rest = held.subarray(Math.max(whole, held.length - MARK_MAX_BYTES));
    rest.copy(chunk, 0);
    carried = rest.length;
    position += bytesRead;
  }
}

/** Last write in epoch milliseconds; a file that vanished sorts last. */
async function modified(file: string): Promise<number> {
  return await stat(file)
    .then(info => info.mtimeMs)
    .catch(() => 0);
}

/** How much of a transcript a search holds at once. */
const MENTION_CHUNK_BYTES = 1024 * 1024;

/**
 * Whether a transcript names `needle`. A file that cannot be read names nothing.
 *
 * Searched a chunk at a time, never read whole: up to {@link NEWEST} transcripts are searched at once
 * and one of them can be hundreds of megabytes, so a whole read of each was a repair that could take
 * the daemon down. Each chunk keeps the previous one's last bytes, so a mention split across the
 * boundary between two chunks is still found.
 */
async function mentions(file: string, needle: string, within = Number.POSITIVE_INFINITY): Promise<boolean> {
  const wanted = Buffer.from(needle, 'utf8');
  const handle = await open(file, 'r').catch(() => undefined);
  if (handle === undefined) return false;
  try {
    return await search(handle, wanted, within).catch(() => false);
  } finally {
    await handle.close();
  }
}

/** `within`: how many bytes from the start are read at most, in whole chunks. */
async function search(handle: FileHandle, wanted: Buffer, within: number): Promise<boolean> {
  const chunk = Buffer.allocUnsafe(MENTION_CHUNK_BYTES + wanted.byteLength);
  let carried = 0;
  let position = 0;
  for (;;) {
    const { bytesRead } = await handle.read(chunk, carried, MENTION_CHUNK_BYTES, position);
    const filled = carried + bytesRead;
    if (chunk.subarray(0, filled).includes(wanted)) return true;
    if (bytesRead === 0 || position + bytesRead >= within) return false;
    carried = Math.min(wanted.byteLength, filled);
    chunk.copy(chunk, 0, filled - carried, filled);
    position += bytesRead;
  }
}
