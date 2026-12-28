/**
 * What a person reads when a stored database was built by a different version of Ferretry than the one that opened it.
 *
 * A database whose schema hash is not one this build knows is refused and left untouched (`StoreDamage` reason
 * `schema`). The usual cause is not damage: a person went back to an older build after a newer one added tables. So the
 * words say that, say nothing was lost or changed, and name the way out. Fixed text, with no file name or path in it,
 * because the API is reachable by every agent on the host. Real damage (`unparsable`, `io`, …) keeps its own words.
 */
export const NEWER_FILE_WORDS =
  'This file was changed by another version of Ferretry, probably a newer one. Nothing is lost and nothing was changed here. Update Ferretry to use it again.';

/** True when a refusal is the newer-file case (a schema hash this build does not know), not damage of any kind. */
export const isNewerFile = (damage: { readonly reason: string; readonly sentence: string }): boolean =>
  damage.reason === 'schema' && damage.sentence === NEWER_FILE_WORDS;
