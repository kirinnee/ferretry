/** Results are made by the daemon's reader, never accepted from a caller's body. */
import type {
  RegistryProvenance,
  RegistryReviewItem,
  RegistryReviewEntry,
  RegistryInstallPreviewRequest,
  RegistryPublicLocator,
} from '../boundary.ts';

export type RegistryPublicRead =
  | {
      readonly kind: 'public';
      readonly item: RegistryReviewItem;
      readonly provenance: Extract<RegistryProvenance, { source: 'public' }>;
      readonly review?: readonly RegistryReviewEntry[];
    }
  | {
      readonly kind: 'registry';
      readonly signed: Pick<RegistryInstallPreviewRequest, 'signedManifest' | 'item'>;
      readonly fetchedFrom: string;
    };
export interface RegistryPublicReader {
  read(locator: RegistryPublicLocator): Promise<RegistryPublicRead>;
}
