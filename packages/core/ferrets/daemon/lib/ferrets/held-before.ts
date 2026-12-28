import type { JsonlRecords } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { ConversationIdSchema } from '../../../contract/conversation-lease.ts';
import type { FerretHistoryEvent } from '../../../contract/index.ts';

/** What a `session.conversation_followed` line says: no `from` when a restarted daemon finished the switch. */
const FollowedDataSchema = z.strictObject({ from: ConversationIdSchema.optional(), to: ConversationIdSchema });

/**
 * Whether `ferret`'s own journal says it was in `conversation`: a `session.conversation_followed` from it or to it. It decides
 * whose a conversation is, so the whole journal must be sound: one line that cannot be read (a torn last one too), one of another
 * ferret, one out of order or one odd followed line, and the answer is no. No journal is a no.
 */
export function journalSaysHeld(
  journal: JsonlRecords<FerretHistoryEvent> | undefined,
  ferret: string,
  conversation: string,
): boolean {
  if (journal === undefined || journal.unreadable > 0) return false;
  let last = 0;
  let held = false;
  for (const { sessionId, sequence, type, data } of journal.records) {
    if (sessionId !== ferret || sequence <= last) return false;
    last = sequence;
    if (type !== 'session.conversation_followed') continue;
    const followed = FollowedDataSchema.safeParse(data);
    if (!followed.success) return false;
    held ||= followed.data.from === conversation || followed.data.to === conversation;
  }
  return held;
}
