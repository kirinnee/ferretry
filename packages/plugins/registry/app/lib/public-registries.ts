import { WebCryptoRelayCrypto } from '@ferretry/app';
import { PublicRegistryController } from '../features/public/public-registry.ts';
import { IndexedDbMemberKeyStore } from './member-keys.ts';
import { currentGuestClient } from './member-transport.ts';

let held: PublicRegistryController | undefined;
/** One store of followed public registries per document, beside its member subscriptions. */
export function publicRegistries(): PublicRegistryController {
  held ??= new PublicRegistryController({
    crypto: new WebCryptoRelayCrypto(),
    now: () => new Date(),
    store: new IndexedDbMemberKeyStore(),
    openClient: currentGuestClient,
  });
  return held;
}
