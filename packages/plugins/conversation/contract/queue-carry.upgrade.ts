/**
 * Format 1 to 2 of `state/conversation/queue-carry/*.json`: a message it holds may now carry `attachmentNames` beside `attachmentIds` (the name
 * each file goes by in that message). A property that is not required only widens what the document may hold, so every format 1 body
 * is already a valid format 2 body; an older program refuses one with a property it does not know, so the bump tells it this file is
 * not its own. The step checks what it reads and hands it on. Pure (imports only `zod`).
 */
import { z } from 'zod';

const Body = z.looseObject({ messages: z.array(z.unknown()) });

export const keepCarryBody = (old: unknown): unknown => Body.parse(old);
