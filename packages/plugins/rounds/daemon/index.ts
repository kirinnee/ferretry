import { implementDaemon, serveEndpoints } from '@ferretry/kernel/manifest';
import { LoopsEndpoints } from '../contract/index.ts';
import manifest from '../manifest.ts';

/**
 * Mounts the loops half the `loops` plugin builds over its own rows. Asking for it is what starts it: with this plugin off nobody asks,
 * so no loop file is read, no run is stepped and the Board is told of no loop.
 */
export default implementDaemon(manifest, {
  build: ({ needs }) => {
    const half = needs.half.start();
    return {
      routes: serveEndpoints(LoopsEndpoints, half.handlers, error => half.restate(error)),
      provides: { loops: half.api },
      hooks: {
        'board.course': () => [{ id: 'rounds', item: half.course }],
        'board.round-roles': () => [{ id: 'rounds', item: half.roles }],
        'board.work-dispatch': () => [{ id: 'rounds', item: half.dispatch }],
        'board.loop-now': () => [{ id: 'rounds', item: half.loopNow }],
      },
      beforeListen: async () => await half.beforeListen(),
    };
  },
});
