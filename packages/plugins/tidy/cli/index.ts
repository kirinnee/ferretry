import { endpointsClient, implementCli } from '@ferretry/kernel/manifest';
import { TidyEndpoints } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { tidyVerbs } from './lib/verbs.ts';

/** `fy gc` and `fy tidy` (§2.3): each verb is a few calls on the Tidy routes; see `lib/verbs.ts`. */
export default implementCli(manifest, {
  build: ({ client, io }) => ({ verbs: tidyVerbs(endpointsClient(TidyEndpoints, client), client, io) }),
});
