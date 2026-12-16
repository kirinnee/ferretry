import { implementCli } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { buildLoopVerbs } from './lib/commands.ts';
import { buildRoundVerbs } from './lib/round-commands.ts';

/**
 * Loops (cli half): `fy loop list|show|new|edit|tighten|pause|resume|stop|settings|halt`: the only agent door to a loop; and
 * `fy round show|finding|verdict`: what a reviewer ferret says in a make task's round.
 */
export default implementCli(manifest, {
  build: ({ client, io }) => ({ verbs: { ...buildLoopVerbs(client, io), ...buildRoundVerbs(client, io) } }),
});
