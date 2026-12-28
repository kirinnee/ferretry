/**
 * Format 1 to 2 of `state/conversation/<ferret>/queue.jsonl`: a line may now carry `attachmentNames` beside `attachmentIds` (the name
 * each file goes by in THAT message, so a message that calls one picture number 4 hands the ferret picture-4, whatever name the store
 * first gave the content). A property that is not required only widens what a line may hold, so every format 1 line is already a valid
 * format 2 line. The bump is for the update's own look: it compares the FORMAT of each stored file, and an older program refuses a line
 * with a property it does not know, so it must be told that this file is not its own. The step checks what it reads and hands it on.
 * Pure (imports only `zod`).
 */
import { z } from 'zod';

const Line = z.looseObject({});

export const keepQueueLine = (old: unknown): unknown => Line.parse(old);
