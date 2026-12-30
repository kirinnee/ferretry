import { implementCli } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { buildLoopVerbs } from './lib/commands.ts';
import { buildRoundVerbs } from './lib/round-commands.ts';
import { buildRunVerbs } from './lib/run-commands.ts';

/**
 * Loops (cli half): `fy loop list|show|new|edit|tighten|pause|resume|stop|settings|halt`: the only agent door to a loop;
 * `fy round show|finding|verdict`: what a reviewer ferret says in a make task's round; `fy round start|stop|status`: a lead
 * puts a make task on rounds and reads where they stand (E10).
 */
export default implementCli(manifest, {
  build: ({ client, io, readText }) => ({
    verbs: { ...buildLoopVerbs(client, io), ...buildRoundVerbs(client, io, readText), ...buildRunVerbs(client, io) },
  }),
});
