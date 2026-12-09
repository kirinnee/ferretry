import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';

/** Loops' app half: no screen yet (the list, a loop, its runs and the settings are L4), so it declares none. */
export default implementApp(manifest, { build: () => ({}) });
