import { z } from 'zod';

/**
 * The value the ask list hands the `ask:input` renderer: the ask's words, who it is from, and which card it is. A loose
 * object, so the Agenda may add fields without breaking the card. `ask` is the card's own id (`A12`: machine-wide), which
 * is how the host finds the request it was raised for (`InputRequest.agendaItemId`); `ref.request` names it directly when
 * the list knows it. Neither carries a value: a card never holds one.
 */
export const InputOnScreenSchema = z.looseObject({
  ask: z.string().optional(),
  ref: z.looseObject({ kind: z.string() }),
  subject: z.string(),
  why: z.string().optional(),
  context: z.string().optional(),
  ferret: z.string().min(1),
  ferretName: z.string(),
  projectId: z.string().optional(),
});
