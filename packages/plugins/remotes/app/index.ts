import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';

/** Remotes (app half): nothing to draw yet. The Machines list and Add machine arrive with their own piece. */
export default implementApp(manifest, { build: () => ({}) });
