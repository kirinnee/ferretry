import { implementCli } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { buildLoopVerbs } from './lib/commands.ts';
import { buildWatchVerbs } from './lib/watch-commands.ts';

/** Loops (cli half): `fy loop list|show|new|edit|tighten|pause|resume|stop|settings|halt`: the only agent door to a loop. */
export default implementCli(manifest, {
  build: ({ client, io }) => ({ verbs: { ...buildLoopVerbs(client, io), ...buildWatchVerbs(client, io) } }),
});
