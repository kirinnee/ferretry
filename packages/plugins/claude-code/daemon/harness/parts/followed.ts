import type { ConversationFollowProof } from '@ferretry/core-ferrets/contract';
import type { FerretId } from '@ferretry/kernel/contract';
import { claudeTranscriptPath, isConversationId } from '../../lib/harness/claude-path.ts';
import { judgeFollowed, windowRecords } from '../../lib/harness/followed-conversation.ts';
import { homeConversationRecord } from '../../lib/harness/run.ts';
import { HOME_FILES } from '../../lib/harness/launch.ts';
import { type ClaudeCore, claudeHome, fenced, type Serves } from './core.ts';
import { forgetTranscriptBinding, homeConversation, projectsRoot } from './transcript.ts';

/**
 * How much of the front of a reported conversation's file is read. A real one is over a gigabyte, so never the whole file:
 * the copy marks (`forkedFrom`) are on the first carried records, and the first dated record of a new conversation is the
 * first lines. A first record longer than this is a "no" (any doubt is).
 */
const FRONT_WINDOW_BYTES = 4 * 1024 * 1024;

const refused = (why: string, missing = false): ConversationFollowProof => ({
  proved: false,
  why,
  ...(missing ? { missing: true } : {}),
});

/**
 * Follows the conversation Claude itself went on in (`Harness.followedConversation` and `followConversation`; the judgment is
 * `lib/harness/followed-conversation.ts`). The file is looked at through the root the transcript reader uses, in the project
 * folder of the conversation the ferret's home names, as a plain file and never as a link.
 */
export const followedPart = (core: ClaudeCore): Serves<'followedConversation' | 'followConversation'> => ({
  async followedConversation({ ferret, reported, bound }): Promise<ConversationFollowProof> {
    try {
      if (!isConversationId(reported) || !isConversationId(bound))
        return refused('the conversation id is not one plain name');
      if (reported === bound) return refused('the conversation is the one already held');
      const home = claudeHome(core, ferret as FerretId);
      const named = await homeConversation(home);
      if (named === undefined) return refused('the ferret’s home names no conversation to compare with');
      const root = await projectsRoot(core, home);
      const file = root.resolve(claudeTranscriptPath(named.cwd, reported, named.project));
      if (!file.ok) return refused('the conversation file is not inside the ferret’s project folder');
      const at = await root.lstat(file.value);
      if (at === undefined) return refused('the conversation file is not there yet', true);
      if (at.kind !== 'file') return refused('the conversation is not a plain file');
      const stat = await root.stat(file.value);
      if (stat?.kind !== 'file') return refused('the conversation is not a plain file');
      const length = Math.min(stat.size, FRONT_WINDOW_BYTES);
      if (length === 0) return refused('the conversation file is empty so far', true);
      const bytes = await root.readBytes(file.value, { offset: 0, length });
      const records = windowRecords(bytes);
      if (records === undefined) return refused('a line of the conversation file is not a record');
      const judged = judgeFollowed({ records, reported, bound });
      // A file with no complete record yet, or with no word yet on where it came from, is still being started: looked at again,
      // not refused for good. A file longer than the window has its front written for good, so waiting changes nothing there.
      return judged.proved
        ? { proved: true, cleared: judged.cleared, size: stat.size }
        : refused(judged.why, (judged.pending === true || records.length === 0) && stat.size <= length);
    } catch {
      return refused('the conversation file could not be read');
    }
  },

  /**
   * One atomic replace of the home's identity record (the file every launch writes and the reader opens), then the reader's
   * memory of the old file is dropped so the next look reads the new one. A home that already names it writes nothing (and keeps what the reader remembers).
   */
  async followConversation(ferret, conversation): Promise<boolean> {
    if (!isConversationId(conversation)) throw new Error('the conversation id must be one plain name');
    const home = claudeHome(core, ferret as FerretId);
    const named = await homeConversation(home);
    if (named === undefined) throw new Error('the ferret’s home names no conversation, so none is followed');
    if (named.id === conversation) return false;
    await home.writeText(
      fenced(home.resolve(HOME_FILES.conversation)),
      homeConversationRecord(conversation, named.cwd, named.project),
    );
    forgetTranscriptBinding(core, ferret as FerretId);
    return true;
  },
});
