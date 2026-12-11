import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';

/** Feed has no screen yet: the Updates & models panel (Refresh, last read) arrives with the poller slice. */
export default implementApp(manifest, { build: () => ({}) });
