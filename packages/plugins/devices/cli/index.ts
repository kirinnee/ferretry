import { implementCli } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';

/** Devices (cli half): no verbs yet; the phone screen is the app's. */
export default implementCli(manifest, { build: () => ({}) });
