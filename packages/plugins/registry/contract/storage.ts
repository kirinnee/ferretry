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
/** Items a publisher withdrew and publishers blocked, kept apart from the installs they speak about. Ids and names only. */
export const RegistryPulls = defineState({
  name: 'pulls',
  path: 'pulls.json',
  store: 'json',
  format: 1,
  maxBytes: 4 * 1024 * 1024,
  onDamaged: { narrower: 'no withdrawal or block is shown or applied until the file is restored' },
});
/** Find's search index (its own worker's file): a cache of the lists, dropped and rebuilt rather than trusted. */
export const RegistryFindIndexState = defineState({
  name: 'find-index',
  path: 'find-index.sqlite',
  store: 'sqlite-cache',
  format: 3,
});
/** The marketplace sites this machine reads (Find lists), by the exact list file each is read from. */
export const RegistrySites = defineState({
  name: 'sites',
  path: 'sites.json',
  store: 'json',
  format: 1,
  // Sixteen addresses at most, each a line: well under this.
  maxBytes: 65_536,
  onDamaged: { narrower: 'no site is read until the file is restored or the sites are added again' },
});
