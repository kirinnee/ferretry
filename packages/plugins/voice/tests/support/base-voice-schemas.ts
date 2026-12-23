/**
 * THE VIEW SCHEMAS AS THEY WERE AT bcddccd551, copied word for word, strict as they were: what a page opened before the update
 * parses with. An answer that holds a field these do not name is refused by such a page, and Talk then says the machine cannot be
 * reached until it reloads. Do not edit these to follow the contract: they are the OLD page.
 */
import { z } from 'zod';
import { NonNegativeFiniteSchema } from '@ferretry/std';

const StateSchema = z.enum(['not_installed', 'installing', 'ready', 'failed']);
const FailureCodeSchema = z.enum([
  'download_failed',
  'hash_mismatch',
  'write_failed',
  'no_disk',
  'no_memory',
  'load_failed',
  'cancelled',
]);
const RuntimeSchema = z.strictObject({
  kind: z.enum(['google', 'native', 'wasm']),
  threads: z.number().int().positive().optional(),
  sentence: z.string().min(1).max(400),
  upgradeBytes: z.number().int().positive().optional(),
});
const EngineSelfTestSchema = z.strictObject({
  loadMs: NonNegativeFiniteSchema,
  decodeMs: NonNegativeFiniteSchema,
  memoryMb: NonNegativeFiniteSchema,
});
const GoogleChoiceSchema = z.enum(['google', 'google-small']);
const ChoiceSchema = z.strictObject({
  selected: GoogleChoiceSchema,
  options: z
    .array(
      z.strictObject({
        id: GoogleChoiceSchema,
        label: z.string().min(1).max(60),
        description: z.string().min(1).max(300),
        credit: z.string().min(1).max(400),
        sizeBytes: z.number().int().positive(),
      }),
    )
    .min(2),
});

export const BaseVoiceEngineViewSchema = z.strictObject({
  state: StateSchema,
  machine: z.string().min(1).max(100),
  label: z.string().min(1).max(200),
  sizeBytes: z.number().int().nonnegative(),
  doneBytes: z.number().int().nonnegative(),
  loaded: z.boolean(),
  failure: z.strictObject({ code: FailureCodeSchema, sentence: z.string().min(1).max(400) }).optional(),
  selfTest: EngineSelfTestSchema.optional(),
  runtime: RuntimeSchema.optional(),
  choice: ChoiceSchema.optional(),
  speaker: z
    .strictObject({
      label: z.string().min(1).max(200),
      sizeBytes: z.number().int().positive(),
      notice: z.string().min(1).max(1200),
    })
    .optional(),
});

export const BaseReplyVoiceViewSchema = z.strictObject({
  state: StateSchema,
  machine: z.string().min(1).max(100),
  label: z.string().min(1).max(200),
  sizeBytes: z.number().int().nonnegative(),
  doneBytes: z.number().int().nonnegative(),
  loaded: z.boolean(),
  failure: z.strictObject({ code: FailureCodeSchema, sentence: z.string().min(1).max(400) }).optional(),
  selfTest: z
    .strictObject({
      loadMs: NonNegativeFiniteSchema,
      speakMs: NonNegativeFiniteSchema,
      audioMs: NonNegativeFiniteSchema,
      realTimeFactor: NonNegativeFiniteSchema,
      memoryMb: NonNegativeFiniteSchema,
    })
    .optional(),
  runtime: RuntimeSchema.optional(),
});
