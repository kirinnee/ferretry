import { PHONE_KEYS, PhoneSchema, TreeNodeSchema } from '@ferretry/plugin-remotes/contract';
import { z } from 'zod';

/** The most phones one machine keeps open at once: each holds its newest picture (at most 1 MiB) in memory. */
export const MAX_OPEN_PHONES = 8;
/** The most screens that may watch one phone. */
export const MAX_VIEWERS_PER_PHONE = 4;
/** How long a worker has to answer an open, a close or a tree before the act is refused. */
export const WORKER_ANSWER_MS = 10_000;

/** Who may drive a phone right now: `free` is whoever holds the grant (a ferret, later); `person` is somebody who took over. */
export const PhoneHolderSchema = z.enum(['free', 'person']);
export type PhoneHolder = z.infer<typeof PhoneHolderSchema>;

/** One phone as listed: the worker it is on, its own shape, and whether a screen of it is open here. */
export const PhoneViewSchema = PhoneSchema.extend({
  worker: z.string().min(1),
  workerName: z.string().min(1),
  open: z.boolean(),
  holder: PhoneHolderSchema,
  /** True only for the screen that asked: it is the one that took the phone over (several screens may watch one phone). */
  heldByYou: z.boolean(),
});
export type PhoneView = z.infer<typeof PhoneViewSchema>;

export const PhonesAnswerSchema = z.strictObject({ phones: z.array(PhoneViewSchema) });
export const TreeAnswerSchema = z.strictObject({ nodes: z.array(TreeNodeSchema) });
export const ControlBodySchema = z.strictObject({ act: z.enum(['take-over', 'hand-back']) });

/** What a viewer sends up its stream: the phone is the stream's, never named in the message. */
export const ViewerInputSchema = z.discriminatedUnion('t', [
  z.strictObject({
    t: z.literal('touch'),
    action: z.enum(['down', 'move', 'up']),
    pointer: z.number().int().min(0).max(9),
    x: z.number().int().min(0).max(8192),
    y: z.number().int().min(0).max(8192),
  }),
  z.strictObject({ t: z.literal('key'), key: z.enum(PHONE_KEYS) }),
  z.strictObject({ t: z.literal('text'), text: z.string().min(1).max(256) }),
]);
export type ViewerInput = z.infer<typeof ViewerInputSchema>;
/** One input message is a few dozen bytes; anything bigger is not one. */
export const VIEWER_INPUT_MAX_BYTES = 1024;

/** The refusals a phone act can end in: each one fixed sentence, never a lower layer's text. */
export const PHONE_REFUSALS = {
  noWorker: { status: 404, code: 'worker_offline', sentence: 'That worker is not connected right now.' },
  noPhone: { status: 404, code: 'no_phone', sentence: 'That worker does not list that phone.' },
  notOpen: { status: 409, code: 'not_open', sentence: 'Open the phone first.' },
  full: { status: 409, code: 'capacity', sentence: 'Close a phone before opening another.' },
  watched: { status: 409, code: 'capacity', sentence: 'That phone already has as many screens watching as it allows.' },
  heldByOther: {
    status: 409,
    code: 'held_by_other',
    sentence: 'Another screen has taken over this phone; it must hand it back first.',
  },
  takenOver: {
    status: 409,
    code: 'taken_over',
    sentence: 'A person has taken over this phone; hand it back to let anyone else drive.',
  },
  busy: { status: 429, code: 'busy', sentence: 'The worker is still catching up; try again in a moment.' },
  silent: { status: 504, code: 'worker_silent', sentence: 'The worker did not answer in time.' },
  refused: { status: 502, code: 'worker_refused', sentence: 'The worker could not do that.' },
  gone: { status: 410, code: 'link_ended', sentence: 'The worker disconnected.' },
} as const;
export type PhoneRefusalName = keyof typeof PHONE_REFUSALS;

/** A phone act refused: the fixed sentence, plus the worker's own one-line reason when it gave one (already bounded and clean). */
export class PhoneRefused extends Error {
  constructor(
    readonly refusal: (typeof PHONE_REFUSALS)[PhoneRefusalName],
    detail?: string,
  ) {
    super(detail === undefined ? refusal.sentence : `${refusal.sentence} ${detail}`);
  }
}
