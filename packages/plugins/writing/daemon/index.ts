import { implementDaemon } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { RunningFerrets } from './adapters/running-ferrets.ts';
import { writingParts } from './launch-parts.ts';
import { PromptAnnouncer } from './lib/announcer.ts';
import { PromptStore } from './lib/prompt-store.ts';
import { writingChangedMessage } from '../contract/index.ts';
import { writingRoutes } from './routes.ts';

/**
 * Writing (daemon half): serves the owner's writing prompt from `writing.yaml` and adds it to every launch. Nothing
 * is cached here: each launch and each read asks the config port, so an edit made in the app, with `fy writing set` or
 * by hand is in the next ferret started.
 *
 * A SAVE through the app or `fy writing set` also reaches the ferrets already running: each gets a queued message
 * that carries the new prompt (the way a passive-learning switch does, docs/launch-settings.md), so it is live on the
 * ferret's next write. DECLARED GAP: a hand edit of `writing.yaml` is not announced; a running ferret reads it from
 * `fy writing` and every new ferret from its launch.
 */
export default implementDaemon(manifest, {
  build({ kernel, needs }) {
    const store = new PromptStore(kernel.config);
    const binaryName = kernel.identity.binaries.client;
    const announcer = new PromptAnnouncer(new RunningFerrets(needs.ferrets, needs.conversation), prompt =>
      writingChangedMessage(prompt, binaryName),
    );
    return {
      routes: writingRoutes(store, announcer, kernel.log),
      hooks: {
        'launch.parts': () => [{ id: 'writing', item: writingParts(() => store.text(), binaryName) }],
      },
    };
  },
});
