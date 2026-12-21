/** Results are made by the daemon's reader, never accepted from a caller's body. */
import type {
  RegistryProvenance,
  RegistryReviewItem,
  RegistryReviewEntry,
  RegistryInstallPreviewRequest,
  RegistryPublicLocator,
  RegistryPublicOpened,
  SharedRegistryFile,
} from '../boundary.ts';

export type RegistryPublicRead =
  | {
      readonly kind: 'selection';
      readonly file: SharedRegistryFile;
      readonly fetchedFrom: string;
      readonly queryOmitted?: true;
    }
  | {
      readonly kind: 'public';
      readonly item: RegistryReviewItem;
      readonly provenance: Extract<RegistryProvenance, { source: 'public' }>;
      readonly review?: readonly RegistryReviewEntry[];
      readonly queryOmitted?: true;
      /** When the list or site says this version was published. Left out when it does not say. */
      readonly publishedAt?: string;
    }
  | {
      readonly kind: 'registry';
      readonly signed: Pick<RegistryInstallPreviewRequest, 'signedManifest' | 'item'>;
      readonly fetchedFrom: string;
      readonly queryOmitted?: true;
    };
export interface RegistryPublicReader {
  read(locator: RegistryPublicLocator): Promise<RegistryPublicRead>;
  open?(locator: RegistryPublicLocator): Promise<RegistryPublicOpened>;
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
