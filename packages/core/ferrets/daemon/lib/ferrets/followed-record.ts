import type { FerretRecord } from '../../../contract/index.ts';

/**
 * The record of a ferret whose harness went on in another conversation: `harnessConversation` is the new one, and the
 * transcript provenance too when it named the old one. NOTHING else changes, and it is the only way the following writes a
 * record (`FerretsService.recordFollowedConversation`): a later change cannot write another field through it.
 */
export function withFollowedConversation(record: FerretRecord, from: string, to: string): FerretRecord {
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
  return { ...record, harnessConversation: to, ...moved };
}
