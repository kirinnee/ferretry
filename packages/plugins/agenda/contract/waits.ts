/**
 * LATER UNTIL SOMETHING HAPPENS (docs/agenda.md § Snoozed): an item is put off until one thing happens, always with a last time beside it.
 *
 * The Later itself is the ordinary one: Asks keeps its time, and brings the item back by it whatever goes wrong here. The Agenda keeps beside it WHAT
 * the item waits for, looks once in a while whether that has come, and then brings the item back as the owner's own "Bring back now" does. It asks for
 * the FACT as it is stored (the ferret's record, the Board's task), never for an event it might have missed, so a restart loses nothing.
 */
import { AskIdSchema } from '@ferretry/core-asks/contract/v2';
import { defineState } from '@ferretry/kernel/contract';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';

export const WAIT_KINDS = ['ferret-rests', 'task-done', 'pull-merged'] as const;

/** One thing that can happen. `ref`: the ferret's id, the task's id, or the pull request's address. */
export const WaitForSchema = z.strictObject({ kind: z.enum(WAIT_KINDS), ref: z.string().min(1).max(400) });
export type WaitFor = z.infer<typeof WaitForSchema>;

/** What a page READS of it: the kind is any word, so a kind added later never makes an open older page refuse the whole list. */
export const WaitOfferSchema = z.object({
  kind: z.string().max(40),
  ref: z.string().max(400),
  /** Completes "When …" and "Waits until …": "pull request 41 is merged". */
  words: z.string().min(1).max(160),
  /** The same where there is little room, a menu and a row on a phone: "its task is done". */
  short: z.string().min(1).max(48),
});
export type WaitOffer = z.infer<typeof WaitOfferSchema>;

/** The most tasks one item names (the bound of an item's own links). */
export const WAIT_TASKS_MAX = 20;

/** `GET /v1/agenda/waits/:ask?tasks=F12,F9`: what this item can wait for now. Empty for one that names nothing, and for a Request (it stops work). */
export const CanWaitSchema = z.object({ can: z.array(WaitOfferSchema) });
export type CanWait = z.infer<typeof CanWaitSchema>;

/** `PUT /v1/agenda/waits/:ask`, sent BEFORE the Later with the same `until`; it counts only while the item sleeps until exactly that time. */
export const WaitPutSchema = z.strictObject({
  on: WaitForSchema,
  until: InstantSchema,
  tasks: z
    .array(z.string().regex(/^[BFIC][1-9][0-9]{0,8}$/u))
    .max(WAIT_TASKS_MAX)
    .default([]),
});
export type WaitPut = z.input<typeof WaitPutSchema>;

/** `GET /v1/agenda/waits`: the items asleep until something happens, and why the ones that came back are back. */
export const WaitsSchema = z.object({
  waits: z.array(z.object({ ask: AskIdSchema, on: WaitOfferSchema, until: InstantSchema })),
  /** One whole sentence for the item: "Back: pull request 41 was merged." */
  backs: z.array(z.object({ ask: AskIdSchema, said: z.string().max(300), at: InstantSchema })),
});
export type Waits = z.infer<typeof WaitsSchema>;

/** At most this many items wait for something at once; one more is refused in words. */
export const WAITS_MAX = 200;
/** Of the reasons why an item is back this many, the newest, stay. */
export const BACKS_KEPT = 100;

export const WaitsFileSchema = z.object({
  waits: z.array(
    z.object({
      ask: AskIdSchema,
      on: WaitForSchema.extend({ words: z.string().max(160), short: z.string().max(48) }).strip(),
      until: InstantSchema,
      /** From when on it counts: the instant BEFORE it was looked up whether this can still happen. */
      since: InstantSchema,
      /** The item was seen asleep with it. Until then its Later may still be on the way from a device. */
      slept: z.literal(true).optional(),
    }),
  ),
  backs: WaitsSchema.shape.backs,
});
export type WaitsFile = z.infer<typeof WaitsFileSchema>;
export type StoredWait = WaitsFile['waits'][number];

/** `state/agenda/waits.json`. A version that does not know it leaves it alone: its items then come back by their time. */
export const WAITS = defineState({
  name: 'waits',
  path: 'waits.json',
  store: 'json',
  format: 1,
  schema: WaitsFileSchema,
  // 200 waits and 100 reasons, each well under a kilobyte.
  maxBytes: 384 * 1024,
  onDamaged: { narrower: 'a damaged file reads as no waits: every item still comes back at the time beside it' },
});
