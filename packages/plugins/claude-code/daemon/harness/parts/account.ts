import { LaunchRefusal, type LaunchSpec } from '@ferretry/core-ferrets/contract';
import { MAX_ROOT_WINDOW_BYTES, type FencedPath, type RootHandle } from '@ferretry/kernel/contract';
import { CLAUDE_CODE_LAUNCH_SETTINGS } from '../../../contract/index.ts';
import { claudeProjectFolder, claudeTranscriptPath, isConversationId } from '../../lib/harness/claude-path.ts';
import { isHelperFile, isHelperTranscript, MAX_HELPER_FILES, runningHelpers } from '../../lib/harness/helper-files.ts';
import { ownedAs, ownerState, type OwnerState } from '../../lib/harness/session-owner.ts';
import { type ClaudeCore, claudeHome } from './core.ts';
import { asObject, type Json, linesOf, MAX_FORK_BYTES, sourceBytes } from './fork.ts';
import { historyPart } from './history.ts';

const UNREADABLE =
  "this conversation belongs to a Claude account, and the account of the login it moves onto could not be read, so Claude Code would stop at its 'belongs to another account' screen; start a new conversation on this login instead";
const HELPER_RUNNING = (count: number): string =>
  `this conversation started ${String(count)} helper${count === 1 ? '' : 's'} that may still be running (no finished notice is in it yet), so it was not copied to the other Claude account; it can move when ${count === 1 ? 'it has' : 'they have'} finished (or stop ${count === 1 ? 'it' : 'them'}), so move it again then`;
const HELPER_ODD =
  "this conversation's helper folder holds a link or a file of an odd kind where Claude Code keeps a helper's transcript, so the conversation was not copied to the other Claude account; start a new conversation on this login instead";
const HELPER_TOO_MANY =
  "this conversation's helper folder holds more helper files than Claude Code writes, so the conversation was not copied to the other Claude account; start a new conversation on this login instead";
const HELPER_CHANGED =
  "a helper's transcript of this conversation changed or could not be read while it was being copied, so nothing was written; try the move again in a moment";
const NOT_PROVEN =
  'the conversation copied for the new Claude account was written but Claude Code would not find it, so it was taken out again and nothing was started';
const NOT_FOUND =
  "this conversation could not be found where Claude Code keeps it, so it could not be made this login's own and Claude Code would not resume it; start a new conversation on this login instead";
const TOO_LARGE = 'that conversation is too large to copy (over 256 MB)';

/** What a launch resumes: the conversation id, and the project folder Claude keeps it in when that is not the launch folder's own spelling. */
export interface Resumed {
  readonly id: string;
  readonly project?: string;
}

/** The longest line looked at for an owner record: a record is a few hundred bytes, so a longer line is never one. */
const MAX_OWNER_LINE = 64 * 1024;
/** The most project folders listed to find a conversation (`hasConversation` keeps the same bounds). */
const MAX_PROJECT_FOLDERS = 1_000;
const MAX_POOL_PROJECT_FOLDERS = 5_000;
const NEWLINE = 0x0a;

/**
 * The `session-owner` records of one transcript and its size, read through one no-link descriptor in windows: only a short
 * line is ever held, so the size of the conversation (which only a COPY is bounded by) never stops an ordinary resume.
 */
async function scanOwners(
  home: RootHandle,
  file: FencedPath,
): Promise<{ readonly owners: readonly Json[]; readonly size: number }> {
  const opened = await home.openBytes?.(file);
  if (opened === undefined) throw new Error('the source conversation could not be opened without following a link');
  const owners: Json[] = [];
  let pending: Uint8Array[] = [];
  let held = 0;
  let skipped = false;
  const finish = (): void => {
    if (!skipped && held > 0) {
      try {
        const record = asObject(JSON.parse(new TextDecoder().decode(Buffer.concat(pending))));
        if (record?.type === 'session-owner') owners.push(record);
      } catch {
        // A line that is not JSON is no owner record.
      }
    }
    pending = [];
    held = 0;
    skipped = false;
  };
  try {
    const { size } = await opened.stat();
    for (let offset = 0; offset < size; ) {
      const chunk = await opened.read(offset, Math.min(MAX_ROOT_WINDOW_BYTES, size - offset));
      if (chunk.length === 0) break;
      offset += chunk.length;
      for (let begin = 0; begin < chunk.length; ) {
        const newline = chunk.indexOf(NEWLINE, begin);
        const end = newline < 0 ? chunk.length : newline;
        if (!skipped) {
          if (held + (end - begin) > MAX_OWNER_LINE) {
            skipped = true;
            pending = [];
            held = 0;
          } else {
            pending.push(chunk.slice(begin, end));
            held += end - begin;
          }
        }
        if (newline < 0) break;
        finish();
        begin = newline + 1;
      }
    }
    finish();
    if (!(await opened.stillNames())) throw new Error('the source conversation changed while it was being read');
    return { owners, size };
  } finally {
    await opened.close();
  }
}

/**
 * Where Claude keeps this conversation: under the spelling Ferretry keys the folder by (the logical folder), else in whichever
 * project folder holds the id (Claude keys by the PHYSICAL folder, so a folder reached through a link spells its real path).
 * `unknown` when the listing cannot say (a link or an odd entry among the folders, or too many of them): that is Claude's to find.
 */
async function sourceOf(
  pool: RootHandle,
  pooled: boolean,
  projects: FencedPath,
  folder: string,
  conversation: string,
): Promise<{ readonly relative: string; readonly file: FencedPath } | 'absent' | 'unknown'> {
  const ours = claudeTranscriptPath(folder, conversation);
  const direct = pool.resolve(ours);
  if (direct.ok && (await pool.lstat(direct.value))?.kind === 'file') return { relative: ours, file: direct.value };
  const entries = await pool.entries(projects);
  if (entries.length > (pooled ? MAX_POOL_PROJECT_FOLDERS : MAX_PROJECT_FOLDERS)) return 'unknown';
  for (const entry of entries) {
    if (entry.kind === 'symlink' || entry.kind === 'other') return 'unknown';
    if (entry.kind !== 'directory') continue;
    const relative = `projects/${entry.name}/${conversation}.jsonl`;
    const file = pool.resolve(relative);
    if (!file.ok) return 'unknown';
    if ((await pool.lstat(file.value))?.kind === 'file') return { relative, file: file.value };
  }
  return 'absent';
}

/** One helper file of the conversation, read whole: a transcript's lines (rewritten like the main file's) or a meta file's bytes (kept). */
interface HelperFile {
  readonly name: string;
  readonly lines?: ReturnType<typeof linesOf>;
  readonly bytes: Uint8Array;
}

/** One file read whole through one no-link descriptor, bounded by what is left of the copy's size; `undefined` when it changed, vanished or could not be read. */
async function readBounded(
  pool: RootHandle,
  file: FencedPath,
  room: number,
): Promise<{ readonly bytes: Uint8Array } | 'too_large' | undefined> {
  try {
    const opened = await pool.openBytes?.(file);
    if (opened === undefined) return undefined;
    try {
      const { size } = await opened.stat();
      if (size > room) return 'too_large';
      const bytes = new Uint8Array(size);
      let offset = 0;
      while (offset < size) {
        const chunk = await opened.read(offset, Math.min(MAX_ROOT_WINDOW_BYTES, size - offset));
        if (chunk.length === 0) break;
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      // A file that got SHORTER while it was read (fewer bytes came than its size said) changed: not copied cut.
      if (offset < size || !(await opened.stillNames())) return undefined;
      return { bytes };
    } finally {
      await opened.close();
    }
  } catch {
    return undefined;
  }
}

/**
 * The helper files a copy of this conversation carries: `agent-<id>.jsonl` and `agent-<id>.meta.json` of its `subagents` folder,
 * read only. Everything else in there (a `model-calls` folder, other names) and beside it is left where it is, and a helper
 * whose file is MISSING changes nothing: Claude Code goes on without it. Refused: a helper that still runs, a link or any
 * file that is not a plain one under a helper name, too many files, more bytes than the copy may hold, a file that changes
 * while it is read. `room` is what is left of the 256 MB for everything together.
 */
async function helperFilesOf(
  pool: RootHandle,
  relative: string,
  mainLines: ReturnType<typeof linesOf>,
  room: number,
): Promise<{ readonly files: readonly HelperFile[] } | { readonly sentence: string }> {
  const folder = pool.resolve(`${relative.slice(0, -'.jsonl'.length)}/subagents`);
  if (!folder.ok) return { sentence: HELPER_ODD };
  const kind = (await pool.lstat(folder.value))?.kind;
  if (kind !== undefined && kind !== 'directory') return { sentence: HELPER_ODD };
  const named = kind === undefined ? [] : (await pool.entries(folder.value)).filter(entry => isHelperFile(entry.name));
  if (named.length > MAX_HELPER_FILES) return { sentence: HELPER_TOO_MANY };
  if (named.some(entry => entry.kind !== 'file' || entry.links > 1)) return { sentence: HELPER_ODD };
  if (named.reduce((total, entry) => total + entry.size, 0) > room) return { sentence: TOO_LARGE };
  const files: HelperFile[] = [];
  let left = room;
  for (const entry of [...named].sort((one, other) => (one.name < other.name ? -1 : 1))) {
    const path = pool.resolve(`${relative.slice(0, -'.jsonl'.length)}/subagents/${entry.name}`);
    if (!path.ok) return { sentence: HELPER_ODD };
    const read = await readBounded(pool, path.value, left);
    if (read === 'too_large') return { sentence: TOO_LARGE };
    if (read === undefined) return { sentence: HELPER_CHANGED };
    left -= read.bytes.length;
    files.push({
      name: entry.name,
      bytes: read.bytes,
      ...(isHelperTranscript(entry.name) ? { lines: linesOf(read.bytes) } : {}),
    });
  }
  // Each file on its own (the main conversation, then each helper transcript): the helpers' records are told apart by their own times.
  const running = runningHelpers([
    mainLines.map(line => line.record),
    ...files.flatMap(file => (file.lines === undefined ? [] : [file.lines.map(line => line.record)])),
  ]);
  return running.length > 0 ? { sentence: HELPER_RUNNING(running.length) } : { files };
}

/** What judging a resume found: it goes as it is (maybe under another project folder), it needs a COPY owned by the target account, or it is refused. */
type Judged =
  | { readonly kind: 'resume'; readonly resumed: Resumed }
  | { readonly kind: 'refuse'; readonly sentence: string }
  | {
      readonly kind: 'copy';
      readonly pool: RootHandle;
      readonly found: { readonly relative: string; readonly file: FencedPath };
      readonly lines: ReturnType<typeof linesOf>;
      readonly helpers: readonly HelperFile[];
      readonly account: NonNullable<LaunchSpec['account']>;
    };

/** Whether this ferret has no home folder at all: it was never started. A home that cannot be looked at is not missing (that throws). */
async function homeIsMissing(core: ClaudeCore, spec: LaunchSpec): Promise<boolean> {
  const homes = core.deps.roots.root('agent-homes');
  const own = homes.resolve(spec.ferret);
  return own.ok && (await homes.lstat(own.value)) === undefined;
}

/**
 * The decision half of {@link resumableAs}, READ-ONLY: everything a launch decides about a resumed conversation before it
 * writes anything. The launch acts on the answer; {@link resumeRefusalOf} gives it to a move BEFORE a live pane is stopped.
 */
async function judgeResume(core: ClaudeCore, spec: LaunchSpec, conversation: string, unborn = false): Promise<Judged> {
  const as = (id: string): Judged => ({ kind: 'resume', resumed: { id } });
  if (!isConversationId(conversation) || !spec.folder.startsWith('/')) return as(conversation);
  // Where the home's `projects` really is, as `hasConversation` looks: the shared pool behind its link, else the home's own folder.
  const home = claudeHome(core, spec.ferret);
  const projectsInHome = home.resolve('projects');
  // A ferret that is not made yet has no home: asked about its first launch, the conversation is where the launch will link it.
  const first = unborn && (await homeIsMissing(core, spec));
  const kind = projectsInHome.ok && !first ? (await home.lstat(projectsInHome.value))?.kind : undefined;
  if (kind !== 'symlink' && kind !== 'directory' && !first) return as(conversation);
  const pooled = kind === 'symlink' || first;
  const pool = pooled ? core.deps.roots.historyPool() : home;
  const projects = pool.resolve('projects');
  if (!projects.ok) return as(conversation);
  const found = await sourceOf(pool, pooled, projects.value, spec.folder, conversation);
  // A listing that cannot say is Claude's to find; with no account to align there is nothing to say either.
  if (found === 'unknown' || (found === 'absent' && (spec.account === undefined || first))) return as(conversation);
  if (found === 'absent') return { kind: 'refuse', sentence: NOT_FOUND };
  const { owners, size } = await scanOwners(pool, found.file);
  const state: OwnerState = ownerState(owners, spec.account);
  // Where Claude keeps it when that is not the folder's own spelling: the launch record names it for Ferretry's reader.
  const folderName = found.relative.split('/')[1];
  const keptIn = folderName === undefined || folderName === claudeProjectFolder(spec.folder) ? undefined : folderName;
  const resumed = (id: string): Judged => ({
    kind: 'resume',
    resumed: keptIn === undefined ? { id } : { id, project: keptIn },
  });
  if (state === 'none' || state === 'same') return resumed(conversation);
  if (state === 'unknown' || spec.account === undefined) {
    // A relaunch on the very login the last launch ran on (its runtime and its login) changes no account,
    // so there is nothing to align and nothing to refuse, however the account file reads now.
    const last = await core.deps.state.read(CLAUDE_CODE_LAUNCH_SETTINGS, spec.ferret).catch(() => undefined);
    // A record from before the login was kept names the runtime alone: the same runtime is then the same login.
    if (
      last?.ok &&
      last.value !== undefined &&
      last.value.runtime === spec.runtime &&
      (last.value.login === undefined || last.value.login === spec.login)
    )
      return resumed(conversation);
    return { kind: 'refuse', sentence: UNREADABLE };
  }
  if (size > MAX_FORK_BYTES) return { kind: 'refuse', sentence: TOO_LARGE };
  const lines = linesOf(await sourceBytes(pool, found.file, 'copy'));
  // A conversation that ran helpers carries their transcripts into the copy; one that ran none (and has no folder of them) reads nothing more.
  const helped = await helperFilesOf(pool, found.relative, lines, MAX_FORK_BYTES - size);
  if ('sentence' in helped) return { kind: 'refuse', sentence: helped.sentence };
  return { kind: 'copy', pool, found, lines, helpers: helped.files, account: spec.account };
}

/**
 * The conversation a Claude launch resumes, made the TARGET account's own when it is not (docs/migration-claude-account.md).
 *
 * Claude Code writes `session-owner` records into a conversation and stops a resume whose owner is not the account signed in
 * at "This session belongs to another account". So when the conversation's owner records do not all name `spec.account`
 * (the login this launch signs in as), the conversation is COPIED under a fresh id, beside the source and with its owner
 * records rewritten, and the copy is what is resumed. The source is read and never written; a second resume finds the owner
 * matching and changes nothing. The owner records are read in windows, so a conversation of any size is resumed on the same
 * account; the 256 MB bound applies only to a copy. The transcript is found under either spelling of the folder (logical, or
 * the physical one Claude keys a linked folder by).
 * Answers the id to resume: `conversation` itself unless a copy was made, and the project folder Claude keeps it in when that is
 * not the spelling of the launch folder (the launch record keeps it, so Ferretry's own reader opens the same file). Refuses (a {@link LaunchRefusal}, one plain
 * sentence, nothing started) when the owner is another account's but the target's ids cannot be read (unless this is the same
 * login as the last launch), when a helper it started may still run, a helper file is a link or an odd kind, or the conversation is too large to copy (helpers' files included), when it cannot be found, or when
 * the copy would not be found.
 */
export async function resumableAs(core: ClaudeCore, spec: LaunchSpec, conversation: string): Promise<Resumed> {
  const judged = await judgeResume(core, spec, conversation);
  if (judged.kind === 'refuse') throw new LaunchRefusal(judged.sentence);
  // From here a ferret resumes it: the pool copy is that ferret's, never one to take back.
  core.imported.delete(conversation);
  if (judged.kind === 'resume') return judged.resumed;
  const { pool, found, lines, helpers, account } = judged;
  const keptIn = keptInOf(found.relative, spec.folder);
  const resumed = (id: string): Resumed => (keptIn === undefined ? { id } : { id, project: keptIn });
  const id = core.deps.newConversationId();
  if (!isConversationId(id) || id === conversation)
    throw new LaunchRefusal('a fresh conversation id could not be made');
  const rewritten = (all: ReturnType<typeof linesOf>): Uint8Array =>
    new TextEncoder().encode(
      all
        .map(({ bytes, record }) =>
          record === undefined
            ? new TextDecoder().decode(bytes)
            : `${JSON.stringify(ownedAs(record, account, conversation, id))}\n`,
        )
        .join(''),
    );
  const body = rewritten(lines);
  // Each helper's transcript is renamed like the main one (its lines name the PARENT conversation); a meta file is kept as it is.
  const carried = helpers.map(file => ({
    name: file.name,
    bytes: file.lines === undefined ? file.bytes : rewritten(file.lines),
  }));
  if (body.length + carried.reduce((total, file) => total + file.bytes.length, 0) > MAX_FORK_BYTES)
    throw new LaunchRefusal(TOO_LARGE);
  // The copy sits beside the source: Claude looks for it in the folder it keyed this one by.
  const relative = `${found.relative.slice(0, found.relative.lastIndexOf('/'))}/${id}.jsonl`;
  const file = pool.resolve(relative);
  const folder = pool.resolve(relative.slice(0, relative.lastIndexOf('/')));
  const partial = pool.resolve(`${relative}.part`);
  if (!file.ok || !folder.ok || !partial.ok)
    throw new LaunchRefusal('the copied conversation would be outside the folders Ferretry may use');
  await pool.makeDirectory(folder.value, { mode: 0o700 });
  // The helpers' files stand there BEFORE the main copy gets its name: a crash leaves strays under an id nothing resumes, never a half conversation.
  const standing: FencedPath[] = [];
  const takeBack = async (): Promise<void> => {
    for (const path of standing) await pool.remove(path).catch(() => undefined);
  };
  try {
    if (carried.length > 0) {
      const helperFolder = pool.resolve(`${relative.slice(0, -'.jsonl'.length)}/subagents`);
      if (!helperFolder.ok) throw new LaunchRefusal('the copied helpers would be outside the folders Ferretry may use');
      await pool.makeDirectory(helperFolder.value, { mode: 0o700 });
      for (const helper of carried) {
        const target = pool.resolve(`${relative.slice(0, -'.jsonl'.length)}/subagents/${helper.name}`);
        const temporary = pool.resolve(`${relative.slice(0, -'.jsonl'.length)}/subagents/${helper.name}.part`);
        if (!target.ok || !temporary.ok)
          throw new LaunchRefusal('the copied helpers would be outside the folders Ferretry may use');
        await pool.writeBytes(temporary.value, helper.bytes, { exclusive: true });
        try {
          await pool.rename(temporary.value, target.value);
        } catch (error) {
          await pool.remove(temporary.value).catch(() => undefined);
          throw error;
        }
        standing.push(target.value);
      }
    }
    // Written whole under a name no resume looks for, then renamed: a crash leaves a stray `.part`, never a half conversation.
    await pool.writeBytes(partial.value, body, { exclusive: true });
    try {
      await pool.rename(partial.value, file.value);
    } catch (error) {
      await pool.remove(partial.value).catch(() => undefined);
      throw error;
    }
  } catch (error) {
    await takeBack();
    throw error;
  }
  // Only a proof that the id is in no project folder at all takes the copy back: found elsewhere is Claude's to resume.
  if ((await historyPart(core).hasConversation(spec, id)) === false) {
    await pool.remove(file.value).catch(() => undefined);
    await takeBack();
    throw new LaunchRefusal(NOT_PROVEN);
  }
  return resumed(id);
}

/** The refusal sentence a launch resuming `conversation` under `spec` would give, or `undefined` when it would go: asked read-only, before a pane is stopped. */
export async function resumeRefusalOf(
  core: ClaudeCore,
  spec: LaunchSpec,
  conversation: string,
): Promise<string | undefined> {
  const judged = await judgeResume(core, spec, conversation, true);
  return judged.kind === 'refuse' ? judged.sentence : undefined;
}

/** The project folder Claude keeps a conversation in when that is not the launch folder's own spelling. */
function keptInOf(relative: string, folder: string): string | undefined {
  const folderName = relative.split('/')[1];
  return folderName === undefined || folderName === claudeProjectFolder(folder) ? undefined : folderName;
}
