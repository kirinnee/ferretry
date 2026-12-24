import type { FerretRecord } from '../../../contract/index.ts';
import { LAUNCHES_KEPT } from './launch-evidence.ts';

/**
 * What a followed conversation changes in a record, from the proof the harness gave: `cleared` (a `/clear` stands between the
 * two conversations) and `size` (the new conversation's length in bytes when it was proved).
 */
export interface FollowedRecordChange {
  readonly cleared: boolean;
  readonly size: number;
}

/**
 * The record of a ferret whose harness went on in another conversation, and the ONLY way the following writes a record
 * (`FerretsService.recordFollowedConversation`): a later change cannot write another field through it. What changes:
 *
 * - `harnessConversation` is the new one, and the transcript provenance too when it named the old one;
 * - after a `/clear`, `earlierConversation` is set (sticky, as a launch that opens a new conversation sets it), so Usage says
 *   that an earlier conversation is not counted: what was said before the clear is not in the new file;
 * - a ferret started from another ferret's conversation (`spendFrom`) counts only what is written after the boundary, and the
 *   reader ignores a boundary that names another conversation than the record's. After a COPY the new file carries that
 *   inherited part, so the boundary is moved onto it, at the end of what the copy held when it was proved: the source ferret's
 *   spend is not counted twice. What this ferret itself spent between the old boundary and the copy is not counted either (the
 *   copy's bytes do not line up with the old file's, so the old offset cannot be carried): a declared undercount, never an
 *   overcount. After a `/clear` nothing is carried, and the old boundary is simply left behind.
 */
export function withFollowedConversation(
  record: FerretRecord,
  from: string,
  to: string,
  change: FollowedRecordChange,
): FerretRecord {
  const transcript = record.transcript;
  const moved =
    transcript?.harnessSessionId === from
      ? {
          transcript: {
            ...transcript,
            harnessSessionId: to,
            ...(transcript.file === undefined ? {} : { file: transcript.file.replaceAll(from, to) }),
          },
        }
      : {};
  const carried = !change.cleared && record.spendFrom?.conversation === from;
  const spend = carried ? { spendFrom: { conversation: to, offset: change.size } } : {};
  // Moving the boundary opens no launch, yet what the fork itself spent before the copy is no longer counted: one fresh launch
  // entry (at the last launch's instant, same login) keeps Usage's reading partial instead of a whole read that is lower.
  const mark = carried
    ? {
        launches: [
          ...(record.launches ?? []),
          {
            at: record.launches?.at(-1)?.at ?? record.createdAt,
            ...(record.login === undefined ? {} : { login: record.login }),
            fresh: true,
          },
        ].slice(-LAUNCHES_KEPT),
      }
    : {};
  return {
    ...record,
    harnessConversation: to,
    ...moved,
    ...spend,
    ...mark,
    ...(change.cleared ? { earlierConversation: true as const } : {}),
  };
}
