import type { SiteFolderView } from '../../../contract/site-folder.ts';
import type { MakeSitePreview, MakeSiteRequest } from '../../../contract/wire/registry-site.ts';

/** The daemon's one route for making a site: every file in full, and nothing written. */
export interface ISiteGateway {
  preview(request: MakeSiteRequest): Promise<MakeSitePreview>;
}

/** The folder a site is written into: what it holds, and the one folder level a site needs. Never deletes, never follows a link. */
export interface ISiteFolder {
  /** What the folder holds down to two levels; a folder that is not there is empty. A link in the way is named, never opened. */
  view(path: string): Promise<SiteFolderView & { readonly exists: boolean }>;
  /** Makes a folder (and the ones above it) when it is not there; refuses a link or a file in the way. */
  ensure(path: string): Promise<void>;
}
