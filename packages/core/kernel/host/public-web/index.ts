import type { PublicWebPort } from '../../contract/ports/public-web.ts';
import { PUBLIC_WEB_PLUGINS } from '../../contract/ports/public-web.ts';
import type { Manifest } from '../../manifest/types.ts';

/** The same opt-in and fixed security allow-list guard real and test hosts. A missing adapter fails closed. */
export function publicWebFor(manifest: Manifest, supplied?: PublicWebPort): PublicWebPort {
  return {
    get: async (url, limits) => {
      if (manifest.permissions?.publicWeb !== true || !(PUBLIC_WEB_PLUGINS as readonly string[]).includes(manifest.id))
        throw new Error(`${manifest.id}: publicWeb is not permitted.`);
      if (supplied === undefined) throw new Error(`${manifest.id}: no publicWeb adapter supplied.`);
      return await supplied.get(url, limits);
    },
  };
}
