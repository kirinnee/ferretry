import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';

const Instant = z.string().datetime();

/** What the way up remembers about one stuck thing: since when it has been seen stuck, and each step already taken. */
const StuckSeenSchema = z.strictObject({
  since: Instant,
  /** When its lead step was taken: the lead was told, or there was none to tell. */
  lead: Instant.optional(),
  /** The session its lead step typed to (absent when there was none to tell): the row names THAT one, even after it has ended. */
  told: z.string().min(1).optional(),
  /** The lane a task stood in when first seen stuck: another lane later means the card itself moved. */
  lane: z.string().min(1).optional(),
  /** When it became a row of the machine item "Stuck work". */
  listed: Instant.optional(),
});

/**
 * `state/warden/stuck-work.json`: when this build first looked, and every stuck task or agenda item by key (`task:<id>`,
 * `item:<id>`). Its own small file: nothing in the Warden's state document changes. A thing is dropped the moment it is no
 * longer stuck, so the file holds only what is stuck now.
 */
export const WARDEN_STUCK_WORK = defineState({
  name: 'stuck-work',
  path: 'stuck-work.json',
  store: 'json',
  format: 1,
  maxBytes: 256 * 1024,
  onDamaged: {
    narrower: 'nothing is told or listed as stuck until the next first look has passed its first hour',
  },
  schema: z.strictObject({ format: z.literal(1), firstLook: Instant, things: z.record(z.string(), StuckSeenSchema) }),
});
