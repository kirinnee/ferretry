import { implementDaemon } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { writingParts } from './launch-parts.ts';
import { PromptStore } from './lib/prompt-store.ts';
import { writingRoutes } from './routes.ts';

/** The name of the command a human drives, which the instruction tells a ferret to run. The one place this half says it. */
const BINARY_NAME = 'fy';

/**
 * Writing (daemon half): serves the owner's writing prompt from `writing.yaml` and adds it to every launch. Nothing
 * is cached here: each launch and each read asks the config port, so an edit made in the app, with `fy writing set` or
 * by hand is in the next ferret started.
 *
 * DECLARED GAP: a ferret already running holds the prompt it was started with; its instruction says `fy writing`
 * prints the current one. Pushing a changed prompt into a running ferret is not built.
 */
export default implementDaemon(manifest, {
  build({ kernel }) {
    const store = new PromptStore(kernel.config);
    return {
      routes: writingRoutes(store),
      hooks: {
        'launch.parts': () => [{ id: 'writing', item: writingParts(() => store.text(), BINARY_NAME) }],
      },
    };
  },
});
