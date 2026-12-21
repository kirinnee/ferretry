/**
 * Why the publisher side said no, as a code the HTTP mount answers with and a sentence a person reads.
 * Every refusal is the PERSON'S to fix except `store_damaged` and `export_failed`, which are this
 * machine's: a damaged file is never quietly replaced by an empty one.
 */
const REGISTRY_REFUSALS = [
  'registry_unknown',
  'item_unknown',
  'item_withdrawn',
  'name_taken',
  'registry_full',
  'registries_full',
  'items_full',
  'item_listed',
  'current_changed',
  'undo_expired',
  'public_unavailable',
  'source_unknown',
  'source_ambiguous',
  'source_refused',
  'changed_since_preview',
  'nothing_to_publish',
  'same_as_version',
  'version_unknown',
  'version_current',
  'version_retired',
  'version_linked',
  'version_before_join',
  'signing_unavailable',
  'store_damaged',
  'export_failed',
  'export_too_big',
] as const;
export type RegistryRefusalCode = (typeof REGISTRY_REFUSALS)[number];

export class RegistryRefusal extends Error {
  constructor(
    readonly refusal: RegistryRefusalCode,
    message: string,
  ) {
    super(message);
    this.name = 'RegistryRefusal';
  }
}

/**
 * A public guest's read could not be started now: too many cache misses are being computed, or writes kept superseding
 * the answer. Nothing was wrong with the request; the guest retries. It is not a refusal a person fixes, so it is not
 * one of {@link RegistryRefusalCode}.
 */
export class PublicReadBusy extends Error {
  constructor() {
    super('The registry is busy answering other readers. Try again in a moment.');
    this.name = 'PublicReadBusy';
  }
}
