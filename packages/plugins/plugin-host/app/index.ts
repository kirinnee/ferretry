import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';

/**
 * Plugin Host has no screen of its own yet: the plugin list and the review sheet are the next wave's. The daemon half serves
 * the signed list (`GET /v1/plugins/list`) and every client half they will load.
 */
export default implementApp(manifest, { build: () => ({}) });
