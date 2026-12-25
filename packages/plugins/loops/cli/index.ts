import { implementCli } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { buildLoopVerbs } from './lib/commands.ts';
import { buildRebuildVerbs } from './lib/rebuild-commands.ts';
import { buildRoundVerbs } from './lib/round-commands.ts';
import { buildRunVerbs } from './lib/run-commands.ts';
import { buildWatchVerbs } from './lib/watch-commands.ts';

/**
 * Loops (cli half): `fy loop list|show|new|edit|tighten|pause|resume|stop|settings|halt`: the only agent door to a loop;
 * `fy round show|finding|verdict`: what a reviewer ferret says in a make task's round; `fy round start|stop|status`: a lead
 * puts a make task on rounds and reads where they stand (E10); and the watch verbs.
 */
export default implementCli(manifest, {
  build: context => {
    const { client, io } = context;
    return {
      verbs: {
        ...buildLoopVerbs(client, io),
        ...buildRoundVerbs(client, io),
        ...buildRebuildVerbs(client, io, context.readText?.bind(context)),
        ...buildRunVerbs(client, io, context.readText?.bind(context)),
        ...buildWatchVerbs(client, io),
      },
    };
  },
});
