import { endpoint, endpoints } from '@ferretry/kernel/contract';
import { z } from 'zod';

/** A whole map: every part of ONE build, in order. */
export const MapAnswerSchema = z.object({ parts: z.array(z.string()).min(1) });
/** One part for the hook; no text: this map has fewer parts. */
export const MapPartAnswerSchema = z.object({ text: z.string().optional() });

export const StepRequestSchema = z.strictObject({ text: z.string().max(4_000) });
/** What stands now, and the words it replaced. */
export const StepAnswerSchema = z.object({
  id: z.string(),
  text: z.string().optional(),
  replaced: z.string().optional(),
});
export const NoteRequestSchema = z.strictObject({ text: z.string().max(4_000) });
export const NoteAnswerSchema = z.object({ id: z.string() });
/** What was closed, one plain line each. */
export const DoneAnswerSchema = z.object({ closed: z.array(z.string()) });

const SMALL = 16 * 1024;
export const MapEndpoints = endpoints({
  read: endpoint('GET /v1/map/:ferret', { response: MapAnswerSchema }),
  part: endpoint('GET /v1/map/:ferret/parts/:part', { response: MapPartAnswerSchema }),
  next: endpoint('PUT /v1/map/:ferret/steps/:id', {
    request: StepRequestSchema,
    maxBytes: SMALL,
    response: StepAnswerSchema,
  }),
  add: endpoint('POST /v1/map/:ferret/notes', {
    request: NoteRequestSchema,
    maxBytes: SMALL,
    response: NoteAnswerSchema,
  }),
  done: endpoint('POST /v1/map/:ferret/done/:id', {
    request: z.strictObject({}),
    maxBytes: SMALL,
    response: DoneAnswerSchema,
  }),
});
