/**
 * THE STEP: a ferret's own bookkeeping, a private card under a card or a ferret (docs: Work plan §2.2). It is the same
 * record as a card, so it has no wire shape of its own: what makes it a step is `visibility: 'private'`. A step is never
 * on a lane page or in the board count, shows in its parent's "Steps" page and its ferret's panel, and never keeps a
 * ferret live. It is cited like any card (`&F456`). Nothing reads this yet; B4 moves steps off the board.
 */
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { z } from 'zod';
import { CardIdSchema } from './refs.ts';

/** The visibility value that makes a card a step. */
export const STEP_VISIBILITY = 'private' as const;

/**
 * Whether a card is a step. A card with NO stored visibility is not judged here: the daemon's own default rule (`taskVisibility`)
 * decides those, and a contract that guessed it would disagree with the daemon.
 */
export const isStep = (card: { readonly visibility?: 'public' | 'private' | undefined }): boolean =>
  card.visibility === STEP_VISIBILITY;

/** A step, the card it sits under (`null` for a ferret's step under no card), and the ferret that owns it. */
export const StepRefSchema = z.strictObject({
  id: CardIdSchema,
  card: CardIdSchema.nullable(),
  ferret: FerretIdSchema,
});
export type StepRef = z.infer<typeof StepRefSchema>;
