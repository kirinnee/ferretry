import { defineState } from '@ferretry/kernel/contract';
import { defineSealedDocument } from '@ferretry/core-vault/contract';

/** Today's public-link keys retain the vault cipher and per-link AAD. */
export const RegistryLinkKeys = defineSealedDocument({
  name: 'link-keys',
  path: 'link-keys.json',
  additionalData: 'catalog-link:',
  stamped: false,
});
export const RegistryInstallPrefs = defineState({
  name: 'install-prefs',
  path: 'install-prefs.json',
  store: 'json',
  format: 1,
});
/** Find's search index (its own worker's file): a cache of the lists, dropped and rebuilt rather than trusted. */
export const RegistryFindIndexState = defineState({
  name: 'find-index',
  path: 'find-index.sqlite',
  store: 'sqlite-cache',
  format: 2,
});
