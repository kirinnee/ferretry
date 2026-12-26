import type { ConversationFollowProof } from '@ferretry/core-ferrets/contract';
import type { FerretId, RootHandle } from '@ferretry/kernel/contract';
import { claudeTranscriptPath, isConversationId } from '../../lib/harness/claude-path.ts';
import { judgeFollowedByTyped } from '../../lib/harness/followed-by-typed.ts';
import { judgeFollowed, windowRecords } from '../../lib/harness/followed-conversation.ts';
import { homeConversationRecord } from '../../lib/harness/run.ts';
import { HOME_FILES } from '../../lib/harness/launch.ts';
import { type ClaudeCore, claudeHome, fenced, type Serves } from './core.ts';
import {
  forgetTranscriptBinding,
  type HomeConversation,
  homeConversation,
  newerConversations,
  projectsRoot,
} from './transcript.ts';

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

/** The front of `id`'s file in the project folder the ferret's home names, or why there is nothing to judge. */
async function frontOf(root: RootHandle, named: HomeConversation, id: string) {
  const file = root.resolve(claudeTranscriptPath(named.cwd, id, named.project));
  if (!file.ok) return refused('the conversation file is not inside the ferret’s project folder');
  const at = await root.lstat(file.value);
  if (at === undefined) return refused('the conversation file is not there yet', true);
  if (at.kind !== 'file') return refused('the conversation is not a plain file');
  const stat = await root.stat(file.value);
  if (stat?.kind !== 'file') return refused('the conversation is not a plain file');
  const length = Math.min(stat.size, FRONT_WINDOW_BYTES);
  if (length === 0) return refused('the conversation file is empty so far', true);
  const records = windowRecords(await root.readBytes(file.value, { offset: 0, length }));
  if (records === undefined) return refused('a line of the conversation file is not a record');
  return { records, size: stat.size, whole: stat.size <= length };
}

/**
 * Whether the held conversation came from `reported` (`/clear`, then `/resume` back onto the old one): the same judgment asked
 * the other way round, of the HELD conversation's own file. It does not say that `reported` was this ferret's (a fork's source
 * is another's), so the answer is marked `back` and Ferrets asks its journal. Any doubt, a held file that is gone included, is no.
 */
async function wentBack(root: RootHandle, named: HomeConversation, reported: string, bound: string): Promise<boolean> {
  const held = await frontOf(root, named, bound).catch(() => undefined);
  if (held === undefined || !('records' in held)) return false;
  return judgeFollowed({ records: held.records, reported: bound, bound: reported }).proved;
}

/**
 * Whether a file that names no origin is this ferret's own, from what Ferretry itself typed (`lib/harness/followed-by-typed.ts`):
 * the text of a message typed lately AND after the held conversation's last write stands in its records, the held conversation
 * stopped growing before the file began, and it is the
 * ONLY newer conversation of this ferret's folder that no other ferret's home holds. Any doubt is false.
 */
async function ownByTyped(
  core: ClaudeCore,
  ferret: FerretId,
  root: RootHandle,
  named: HomeConversation,
  reported: string,
  records: readonly Record<string, unknown>[],
  typed: readonly { readonly text: string; readonly atMs: number }[],
): Promise<boolean> {
  if (typed.length === 0) return false;
  const held = root.resolve(claudeTranscriptPath(named.cwd, named.id, named.project));
  if (!held.ok) return false;
  const stat = await root.stat(held.value);
  if (stat?.kind !== 'file') return false;
  const heldModifiedMs = Date.parse(stat.modified);
  if (!judgeFollowedByTyped({ records, typed, heldModifiedMs }).proved) return false;
  const since = new Date(heldModifiedMs - 1_000).toISOString();
  const others = await newerConversations(core, ferret, since as never);
  return others.length === 1 && others[0] === reported;
}

/**
 * Follows the conversation Claude itself went on in (`Harness.followedConversation` and `followConversation`; the judgment is
 * `lib/harness/followed-conversation.ts`). The file is looked at through the root the transcript reader uses, in the project
 * folder of the conversation the ferret's home names, as a plain file and never as a link.
 */
export const followedPart = (core: ClaudeCore): Serves<'followedConversation' | 'followConversation'> => ({
  async followedConversation({ ferret, reported, bound, typed }): Promise<ConversationFollowProof> {
    try {
      if (!isConversationId(reported) || !isConversationId(bound))
        return refused('the conversation id is not one plain name');
      if (reported === bound) return refused('the conversation is the one already held');
      const home = claudeHome(core, ferret as FerretId);
      const named = await homeConversation(home);
      if (named === undefined) return refused('the ferret’s home names no conversation to compare with');
      const root = await projectsRoot(core, home);
      const front = await frontOf(root, named, reported);
      if (!('records' in front)) return front;
      const judged = judgeFollowed({ records: front.records, reported, bound });
      if (judged.proved) return { proved: true, cleared: judged.cleared, size: front.size };
      // What was said in the held conversation since then is not in the older one, so an earlier conversation is not counted.
      if (judged.unnamed === true && (await wentBack(root, named, reported, bound)))
        return { proved: true, cleared: true, back: true, size: front.size };
      // No lineage and no mark at all (a Claude that writes none): the message Ferretry typed itself stands in the file.
      if (
        judged.pending === true &&
        (await ownByTyped(core, ferret as FerretId, root, named, reported, front.records, typed ?? []))
      )
        return { proved: true, cleared: true, size: front.size };
      // A file with no complete record yet, or with no word yet on where it came from, is still being started: looked at again,
      // not refused for good. A file longer than the window has its front written for good, so waiting changes nothing there.
      return refused(judged.why, (judged.pending === true || front.records.length === 0) && front.whole);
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
