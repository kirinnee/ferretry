import { z } from 'zod';
import { recordBytes, streamDataRecord } from '../../session/wire/records.ts';
import type {
  SyncFrame,
  SyncGoneFrame,
  SyncIdleFrame,
  SyncSubscribeFrame,
  SyncUnsubscribeFrame,
} from '../../session/wire/sync-frames.ts';
import { SYNC_FRAME_MAX_BYTES, SYNC_MAX_ID_BYTES, SYNC_MAX_OBJECTS } from './limits.ts';

const VersionSchema = z.strictObject({ epoch: z.number().int().min(0), seq: z.number().int().min(0) });
const ObjectIdSchema = z
  .string()
  .min(1)
  .refine(id => new TextEncoder().encode(id).length <= SYNC_MAX_ID_BYTES);

const SubscribeSchema = z.strictObject({
  t: z.literal('sync-subscribe'),
  objects: z
    .array(z.strictObject({ id: ObjectIdSchema, from: z.union([z.literal('none'), VersionSchema]) }))
    .min(1)
    .max(SYNC_MAX_OBJECTS),
});
const UnsubscribeSchema = z.strictObject({
  t: z.literal('sync-unsubscribe'),
  objects: z.array(ObjectIdSchema).min(1).max(SYNC_MAX_OBJECTS),
});

/** What a device may send: a request to follow objects, or to stop. Anything else is `undefined`, never a guess. */
export function parseClientFrame(text: string): SyncSubscribeFrame | SyncUnsubscribeFrame | undefined {
  if (text.length > SYNC_FRAME_MAX_BYTES) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  const subscribe = SubscribeSchema.safeParse(value);
  if (subscribe.success) return subscribe.data;
  const unsubscribe = UnsubscribeSchema.safeParse(value);
  return unsubscribe.success ? unsubscribe.data : undefined;
}

/** A frame as the one text record it travels in, and what that record takes ONCE CARRIED. */
export interface EncodedFrame {
  readonly text: string;
  /** The bytes of the stream's `data` record that carries `text`: what the downstream buffers and the reader takes. */
  readonly bytes: number;
}

/**
 * A frame as the one text record it travels in, or `undefined` when the data record that carries it would not fit one
 * session record. The size is the CARRIED record's, which escapes the frame's JSON a second time, and the fit check is
 * the stream's own (`streamDataRecord`), so a frame this accepts is never one the stream closes over. Never compressed
 * (§14: the length would leak).
 */
export function encodeFrame(frame: SyncFrame): EncodedFrame | undefined {
  const text = JSON.stringify(frame);
  const record = streamDataRecord(text);
  return record === null ? undefined : { text, bytes: recordBytes(record) };
}

/** A frame that is small by construction (an id of at most {@link SYNC_MAX_ID_BYTES}, two versions): it always fits one record. */
export function smallFrame(frame: SyncIdleFrame | SyncGoneFrame): EncodedFrame {
  const text = JSON.stringify(frame);
  return { text, bytes: recordBytes({ t: 'data', text }) };
}
