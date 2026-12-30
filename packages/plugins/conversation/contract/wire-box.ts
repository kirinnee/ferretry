import { COMPOSER_DRAFT_MAX_CHARS } from '@ferretry/core-mailbox/contract';
import { z } from 'zod';

/**
 * `GET /v1/ferrets/:ferretId/box`: the text that stands unsent in the ferret's own message box, exactly as its terminal shows it, or nothing.
 * A message that waits because of it (`waitReason: draft`) offers to send or clear exactly this text (the Mailbox's `POST …/composer`).
 */
export const FerretBoxSchema = z.strictObject({ text: z.string().min(1).max(COMPOSER_DRAFT_MAX_CHARS).optional() });
export type FerretBox = z.infer<typeof FerretBoxSchema>;
