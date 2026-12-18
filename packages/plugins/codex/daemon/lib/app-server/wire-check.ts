/**
 * Compile-time proof that a hand-written wire reader still covers the GENERATED type it reads.
 *
 * Our readers are deliberately narrower than the wire (they name only the fields the client uses, and they tolerate every
 * field they do not name), so they cannot simply be `z.ZodType<Generated>`. What they must keep is this: every field a
 * reader names still EXISTS in the generated type (a rename or removal is a compile error, optional fields included), and
 * everything the generator can put there is something the reader accepts (a widened or nullable field is a compile
 * error). A regenerate that moves a used field therefore fails `task check` before it can fail a user.
 */
import type { z } from 'zod';

type AllKeys<G> = G extends unknown ? keyof G : never;

/** The type of field `K` across every member of `G`; a member without it contributes `undefined`. */
type FieldOf<G, K extends PropertyKey> = G extends unknown ? (K extends keyof G ? G[K] : undefined) : never;

/** A reader's named fields: the open index signature of a tolerant object (`z.looseObject`) is not a field. */
type Named<S> = { [K in keyof S as string extends K ? never : number extends K ? never : K]: S[K] };

/** `true` when every field of the reader `S` is in `G` and `G`'s value for it is accepted by `S`. */
export type Covers<S, G> = {
  [K in keyof Named<S>]-?: K extends AllKeys<G> ? ([FieldOf<G, K>] extends [Named<S>[K]] ? true : false) : false;
}[keyof Named<S>] extends true
  ? true
  : false;

/**
 * Declare which generated type a reader covers: `reads<ThreadStatusChangedNotification>()(schema)`.
 * A reader that no longer covers it makes the call fail to compile (the extra argument cannot be supplied).
 */
export const reads =
  <G>() =>
  <S>(
    schema: z.ZodType<S>,
    ..._covers: Covers<S, G> extends true
      ? []
      : [error: 'a field this reader needs is gone or retyped in the generated types']
  ): z.ZodType<S> =>
    schema;
