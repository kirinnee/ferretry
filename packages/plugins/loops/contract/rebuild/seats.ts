/**
 * WHO SITS IN A ROUND. A seat is one ferret with one job; its name is the `slot` the start intents and the role rows already keep, so
 * no stored word changes. `makers` x `areas` reviews: every area is looked at by `makers` reviewers of different makers.
 */
import type { RoundRole } from '../rounds.ts';
import type { Lens } from '../round/finding.ts';
import type { ChangeSize, Risk } from '../round/review-plan.ts';
import type { RebuildSettings } from './settings.ts';

export const BUILDER_SEAT = 'builder';
export const DAMPENER_SEAT = 'dampener';
export const CHECKPOINTER_SEAT = 'checkpointer';
export const REDESIGN_SEAT = 'redesign';
const REVIEW_PREFIX = 'review:';

/** The stored role word each seat is recorded under (`ROUND_ROLES`): the seat, never the word, says what the ferret does. */
export const STORED_ROLE: Readonly<
  Record<'builder' | 'reviewer' | 'dampener' | 'checkpointer' | 'redesign', RoundRole>
> = {
  builder: 'builder',
  reviewer: 'reviewer',
  dampener: 'verifier',
  checkpointer: 'design-reviewer',
  redesign: 'design-reviewer',
};

export type LoopRole = keyof typeof STORED_ROLE;

export const loopRoleOf = (slot: string): LoopRole | undefined => {
  if (slot.startsWith(REVIEW_PREFIX)) return 'reviewer';
  return slot === BUILDER_SEAT || slot === DAMPENER_SEAT || slot === CHECKPOINTER_SEAT || slot === REDESIGN_SEAT
    ? slot
    : undefined;
};

export interface ReviewSeat {
  readonly slot: string;
  /** Which of the run's reviewer runtimes sits here (0, 1, ...): two seats of one area never share it. */
  readonly maker: number;
  readonly lenses: readonly Lens[];
}

/** Lenses dealt into `areas` groups in order: with fewer lenses than groups each lens is a group of its own. */
export const dealLenses = (lenses: readonly Lens[], areas: number): readonly (readonly Lens[])[] => {
  const groups = Math.max(1, Math.min(areas, lenses.length));
  return Array.from({ length: groups }, (_, group) => lenses.filter((_lens, index) => index % groups === group));
};

/** The size and risk rule: small and safe is one review; the rest is seen by two makers; large or risky is split into three areas. */
export const autoReviews = (size: ChangeSize, risk: Risk): { readonly makers: number; readonly areas: number } => {
  if ((size === 'tiny' || size === 'small') && risk === 'low') return { makers: 1, areas: 1 };
  return { makers: 2, areas: size === 'large' || risk === 'high' ? 3 : 1 };
};

export const reviewSeats = (input: {
  readonly size: ChangeSize;
  readonly risk: Risk;
  readonly lenses: readonly Lens[];
  readonly settings: Pick<RebuildSettings, 'makers' | 'areas'>;
}): readonly ReviewSeat[] => {
  const auto = autoReviews(input.size, input.risk);
  const makers = input.settings.makers === 'auto' ? auto.makers : input.settings.makers;
  const areas = input.settings.areas === 'auto' ? auto.areas : input.settings.areas;
  return dealLenses(input.lenses, areas).flatMap((lenses, area) =>
    Array.from({ length: makers }, (_, maker) => ({
      slot: `${REVIEW_PREFIX}${String(maker + 1)}:${String(area + 1)}`,
      maker,
      lenses,
    })),
  );
};
