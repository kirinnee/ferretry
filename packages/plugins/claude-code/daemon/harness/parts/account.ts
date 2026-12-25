import { LaunchRefusal, type LaunchSpec } from '@ferretry/core-ferrets/contract';
import { MAX_ROOT_WINDOW_BYTES, type FencedPath, type RootHandle } from '@ferretry/kernel/contract';
import { CLAUDE_CODE_LAUNCH_SETTINGS } from '../../../contract/index.ts';
import { claudeProjectFolder, claudeTranscriptPath, isConversationId } from '../../lib/harness/claude-path.ts';
import { ownedAs, ownerState, type OwnerState } from '../../lib/harness/session-owner.ts';
import { type ClaudeCore, claudeHome } from './core.ts';
import { asObject, includesSubagent, type Json, linesOf, MAX_FORK_BYTES, sourceBytes } from './fork.ts';
import { historyPart } from './history.ts';

const UNREADABLE =
  "this conversation belongs to a Claude account, and the account of the login it moves onto could not be read, so Claude Code would stop at its 'belongs to another account' screen; start a new conversation on this login instead";
const SUBAGENT =
  "this conversation ran a subagent whose separate transcript cannot be copied to the other Claude account, so Claude Code would stop at its 'belongs to another account' screen; start a new conversation on this login instead";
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

/** What judging a resume found: it goes as it is (maybe under another project folder), it needs a COPY owned by the target account, or it is refused. */
type Judged =
  | { readonly kind: 'resume'; readonly resumed: Resumed }
  | { readonly kind: 'refuse'; readonly sentence: string }
  | {
      readonly kind: 'copy';
      readonly pool: RootHandle;
      readonly found: { readonly relative: string; readonly file: FencedPath };
      readonly lines: ReturnType<typeof linesOf>;
      readonly account: NonNullable<LaunchSpec['account']>;
    };

/**
 * The decision half of {@link resumableAs}, READ-ONLY: everything a launch decides about a resumed conversation before it
 * writes anything. The launch acts on the answer; {@link resumeRefusalOf} gives it to a move BEFORE a live pane is stopped.
 */
async function judgeResume(core: ClaudeCore, spec: LaunchSpec, conversation: string): Promise<Judged> {
  const as = (id: string): Judged => ({ kind: 'resume', resumed: { id } });
  if (!isConversationId(conversation) || !spec.folder.startsWith('/')) return as(conversation);
  // Where the home's `projects` really is, as `hasConversation` looks: the shared pool behind its link, else the home's own folder.
  const home = claudeHome(core, spec.ferret);
  const projectsInHome = home.resolve('projects');
  const kind = projectsInHome.ok ? (await home.lstat(projectsInHome.value))?.kind : undefined;
  if (kind !== 'symlink' && kind !== 'directory') return as(conversation);
  const pooled = kind === 'symlink';
  const pool = pooled ? core.deps.roots.historyPool() : home;
  const projects = pool.resolve('projects');
  if (!projects.ok) return as(conversation);
  const found = await sourceOf(pool, pooled, projects.value, spec.folder, conversation);
  // A listing that cannot say is Claude's to find; with no account to align there is nothing to say either.
  if (found === 'unknown' || (found === 'absent' && spec.account === undefined)) return as(conversation);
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
  if (includesSubagent(lines)) return { kind: 'refuse', sentence: SUBAGENT };
  return { kind: 'copy', pool, found, lines, account: spec.account };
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
 * login as the last launch), when the conversation ran a subagent or is too large to copy, when it cannot be found, or when
 * the copy would not be found.
 */
export async function resumableAs(core: ClaudeCore, spec: LaunchSpec, conversation: string): Promise<Resumed> {
  const judged = await judgeResume(core, spec, conversation);
  if (judged.kind === 'refuse') throw new LaunchRefusal(judged.sentence);
  if (judged.kind === 'resume') return judged.resumed;
  const { pool, found, lines, account } = judged;
  const keptIn = keptInOf(found.relative, spec.folder);
  const resumed = (id: string): Resumed => (keptIn === undefined ? { id } : { id, project: keptIn });
  const id = core.deps.newConversationId();
  if (!isConversationId(id) || id === conversation)
    throw new LaunchRefusal('a fresh conversation id could not be made');
  const body = new TextEncoder().encode(
    lines
      .map(({ bytes, record }) =>
        record === undefined
          ? new TextDecoder().decode(bytes)
          : `${JSON.stringify(ownedAs(record, account, conversation, id))}\n`,
      )
      .join(''),
  );
  if (body.length > MAX_FORK_BYTES) throw new LaunchRefusal(TOO_LARGE);
  // The copy sits beside the source: Claude looks for it in the folder it keyed this one by.
  const relative = `${found.relative.slice(0, found.relative.lastIndexOf('/'))}/${id}.jsonl`;
  const file = pool.resolve(relative);
  const folder = pool.resolve(relative.slice(0, relative.lastIndexOf('/')));
  const partial = pool.resolve(`${relative}.part`);
  if (!file.ok || !folder.ok || !partial.ok)
    throw new LaunchRefusal('the copied conversation would be outside the folders Ferretry may use');
  await pool.makeDirectory(folder.value, { mode: 0o700 });
  // Written whole under a name no resume looks for, then renamed: a crash leaves a stray `.part`, never a half conversation.
  await pool.writeBytes(partial.value, body, { exclusive: true });
  try {
    await pool.rename(partial.value, file.value);
  } catch (error) {
    await pool.remove(partial.value).catch(() => undefined);
    throw error;
  }
  // Only a proof that the id is in no project folder at all takes the copy back: found elsewhere is Claude's to resume.
  if ((await historyPart(core).hasConversation(spec, id)) === false) {
    await pool.remove(file.value).catch(() => undefined);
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
  const judged = await judgeResume(core, spec, conversation);
  return judged.kind === 'refuse' ? judged.sentence : undefined;
}

/** The project folder Claude keeps a conversation in when that is not the launch folder's own spelling. */
function keptInOf(relative: string, folder: string): string | undefined {
  const folderName = relative.split('/')[1];
  return folderName === undefined || folderName === claudeProjectFolder(folder) ? undefined : folderName;
}
