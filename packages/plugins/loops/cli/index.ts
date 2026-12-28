import { implementCli } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { buildWatchVerbs } from './lib/watch-commands.ts';

/** The watch verbs (`fy watch …`). The `fy loop` and `fy round` verbs are the `rounds` plugin's. */
export default implementCli(manifest, { build: ({ client, io }) => ({ verbs: { ...buildWatchVerbs(client, io) } }) });
