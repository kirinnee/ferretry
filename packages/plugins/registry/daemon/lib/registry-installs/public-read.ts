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
      readonly queryOmitted?: true;
    };
export interface RegistryPublicReader {
  read(locator: RegistryPublicLocator): Promise<RegistryPublicRead>;
}

/** Source metadata may be displayed and persisted; download queries may contain credentials. */
export function sourceAddress(address: string): { readonly url: string; readonly queryOmitted: boolean } {
  const url = new URL(address);
  const queryOmitted = url.search !== '';
  url.search = '';
  return { url: url.href, queryOmitted };
}

export const sourceQueryNotice = (): RegistryReviewEntry => ({
  label: 'Source address',
  text: 'Address shown without its query.',
  document: false,
});
