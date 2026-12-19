import { implementCli } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';

/** Remotes (cli half): no verb yet. The Machines list is the app's, and the worker program has its own binary. Every subsystem ships three halves, so this is the empty one. */
export default implementCli(manifest, { build: () => ({ verbs: {} }) });
