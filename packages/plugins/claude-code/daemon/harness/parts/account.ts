import { LaunchRefusal, type LaunchSpec } from '@ferretry/core-ferrets/contract';
import { CLAUDE_CODE_LAUNCH_SETTINGS } from '../../../contract/index.ts';
import { claudeTranscriptPath, isConversationId } from '../../lib/harness/claude-path.ts';
import { ownedAs, ownerState, type OwnerState } from '../../lib/harness/session-owner.ts';
import { type ClaudeCore, claudeHome } from './core.ts';
import { includesSubagent, linesOf, MAX_FORK_BYTES, sourceBytes } from './fork.ts';
import { historyPart } from './history.ts';

const UNREADABLE =
  "this conversation belongs to a Claude account, and the account of the login it moves onto could not be read, so Claude Code would stop at its 'belongs to another account' screen; start a new conversation on this login instead";
const SUBAGENT =
  "this conversation ran a subagent whose separate transcript cannot be copied to the other Claude account, so Claude Code would stop at its 'belongs to another account' screen; start a new conversation on this login instead";
const NOT_PROVEN =
  'the conversation copied for the new Claude account was written but Claude Code would not find it, so it was taken out again and nothing was started';

/**
 * The conversation a Claude launch resumes, made the TARGET account's own when it is not (docs/migration-claude-account.md).
 *
 * Claude Code writes `session-owner` records into a conversation and stops a resume whose owner is not the account signed in
 * at "This session belongs to another account". So when the conversation's owner records do not all name `spec.account`
 * (the login this launch signs in as), the conversation is COPIED under a fresh id with its owner records rewritten, and the
 * copy is what is resumed. The source is read and never written; a second resume finds the owner matching and changes nothing.
 * Answers the id to resume: `conversation` itself unless a copy was made. Refuses (a {@link LaunchRefusal}, one plain
 * sentence, nothing started) when the owner is another account's but the target's ids cannot be read, when the conversation
 * ran a subagent, or when the copy would not be found.
 */
export async function resumableAs(core: ClaudeCore, spec: LaunchSpec, conversation: string): Promise<string> {
  if (!isConversationId(conversation) || !spec.folder.startsWith('/')) return conversation;
  // Where the home's `projects` really is, as `hasConversation` looks: the shared pool behind its link, else the home's own folder.
  const home = claudeHome(core, spec.ferret);
  const projects = home.resolve('projects');
  const kind = projects.ok ? (await home.lstat(projects.value))?.kind : undefined;
  if (kind !== 'symlink' && kind !== 'directory') return conversation;
  const pool = kind === 'symlink' ? core.deps.roots.historyPool() : home;
  const source = pool.resolve(claudeTranscriptPath(spec.folder, conversation));
  // A conversation that is not at the spelling Ferretry keys it by is Claude's to find: nothing here can say who owns it.
  if (!source.ok || (await pool.lstat(source.value))?.kind !== 'file') return conversation;
  const lines = linesOf(await sourceBytes(pool, source.value, 'copy'));
  const records = lines.flatMap(({ record }) => (record === undefined ? [] : [record]));
  const state: OwnerState = ownerState(records, spec.account);
  if (state === 'none' || state === 'same') return conversation;
  if (state === 'unknown' || spec.account === undefined) {
    // A restart on the runtime the last launch ran on changes no account, so there is nothing to align and nothing to refuse.
    const last = await core.deps.state.read(CLAUDE_CODE_LAUNCH_SETTINGS, spec.ferret).catch(() => undefined);
    if (last?.ok && last.value?.runtime !== undefined && last.value.runtime === spec.runtime) return conversation;
    throw new LaunchRefusal(UNREADABLE);
  }
  if (includesSubagent(lines)) throw new LaunchRefusal(SUBAGENT);

  const id = core.deps.newConversationId();
  if (!isConversationId(id) || id === conversation)
    throw new LaunchRefusal('a fresh conversation id could not be made');
  const account = spec.account;
  const encoder = new TextEncoder();
  const body = encoder.encode(
    lines
      .map(({ bytes, record }) =>
        record === undefined
          ? new TextDecoder().decode(bytes)
          : `${JSON.stringify(ownedAs(record, account, conversation, id))}\n`,
      )
      .join(''),
  );
  if (body.length > MAX_FORK_BYTES) throw new LaunchRefusal('that conversation is too large to copy (over 256 MB)');
  const relative = claudeTranscriptPath(spec.folder, id);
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
  if ((await historyPart(core).hasConversation(spec, id)) !== true) {
    await pool.remove(file.value).catch(() => undefined);
    throw new LaunchRefusal(NOT_PROVEN);
  }
  return id;
}
