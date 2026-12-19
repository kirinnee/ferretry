import { z } from 'zod';

/**
 * TAGS, FAVOURITES AND ARCHIVE (W3-1 part 2; https://ferretry-secrets.pages.dev/accounts/ "Every field of an account").
 * Pure schemas: nothing here reads a store. Three plain facts about how the owner keeps their list; none is secret and
 * none reaches a ferret.
 *
 * - A tag is one short lowercase word or phrase, kept once per account.
 * - A favourite is a star on the owner's list.
 * - ARCHIVED hides an account from ferrets entirely (they read it as Never and are never offered it) and from the
 *   default list. Unarchiving never gives back Use automatically: the account returns to Ask first.
 */

export const MAX_TAGS = 12;
const TAG_MAX_LENGTH = 24;

/** The one spelling of a tag: trimmed, spaces collapsed, lowercase (NFKC), one line. */
export const normalisedTag = (text: string): string =>
  text.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();

export const TagSchema = z
  .string()
  .transform(normalisedTag)
  .pipe(
    z
      .string()
      .min(1)
      .max(TAG_MAX_LENGTH)
      .regex(/^[^\p{Cc}\p{Cf}]*$/u, 'a tag is one line with no control characters'),
  );

/** Tags in a write: each normalised, and a repeat is refused rather than silently dropped. */
export const TagsInputSchema = z
  .array(TagSchema)
  .max(MAX_TAGS)
  .refine(tags => new Set(tags).size === tags.length, 'a tag is listed twice');

/** The tags, favourite and archive facts as they rest on an account. A `true` is present; "no" is absent. */
export const AccountOrganisingSchema = z.strictObject({
  tags: z.array(TagSchema).max(MAX_TAGS).optional(),
  favourite: z.literal(true).optional(),
  /** When the owner archived it. */
  archivedAt: z.string().min(1).optional(),
});
export type AccountOrganising = z.infer<typeof AccountOrganisingSchema>;

/** The owner's view of those facts: the one projection. */
export function organisingOf(account: AccountOrganising): {
  readonly tags?: readonly string[];
  readonly favourite?: true;
  readonly archived?: true;
} {
  return {
    ...(account.tags === undefined || account.tags.length === 0 ? {} : { tags: account.tags }),
    ...(account.favourite === true ? { favourite: true as const } : {}),
    ...(account.archivedAt === undefined ? {} : { archived: true as const }),
  };
}
