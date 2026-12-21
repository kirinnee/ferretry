import { ChatLogRowSchema, type ChatLogRow } from '../../app/chat/conversation-rows.ts';
import { InstantSchema } from '@ferretry/std';

/** Invented current-format records for browser and projection fixtures. No transcript text is parsed here. */
export const logRow = (
  seq: number,
  kind: ChatLogRow['kind'],
  text: string,
  fields: Partial<Omit<ChatLogRow, 'id' | 'version' | 'kind' | 'text'>> = {},
): ChatLogRow => ChatLogRowSchema.parse({ id: `invented:${seq}`, version: { epoch: 1, seq }, kind, text, ...fields });

export const timedRow = (
  seq: number,
  kind: ChatLogRow['kind'],
  text: string,
  at: string | number,
  fields: Partial<Omit<ChatLogRow, 'id' | 'version' | 'kind' | 'text'>> = {},
): ChatLogRow =>
  logRow(seq, kind, text, {
    ...fields,
    at: InstantSchema.parse(typeof at === 'number' ? new Date(at).toISOString() : at),
  });
