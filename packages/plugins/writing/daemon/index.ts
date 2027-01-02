import { implementDaemon } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { RunningFerrets } from './adapters/running-ferrets.ts';
import { writingParts } from './launch-parts.ts';
import { PromptAnnouncer } from './lib/announcer.ts';
import { PromptStore } from './lib/prompt-store.ts';
import { announceOnChange } from './lib/watcher.ts';
import { writingChangedMessage } from '../contract/index.ts';
import { writingRoutes } from './routes.ts';

/**
 * Writing (daemon half): serves the owner's writing prompt from `writing.yaml` and adds it to every launch. Nothing
 * is cached here: each launch and each read asks the config port, so an edit made in the app, with `fy writing set`,
 * with `fy config` or by hand is in the next ferret started.
 *
 * A change of the prompt IN EFFECT also reaches the ferrets already running, from the FILE and not from any one
 * route: the config watcher fires when the version in effect moves, and each running ferret is sent one queued
 * notice (the way a passive-learning switch does, docs/launch-settings.md) that says to read `fy writing` before its
 * next write. A held edit does not move what is in effect, so it tells nobody; confirming it does.
 */
export default implementDaemon(manifest, {
  build({ kernel, needs }) {
    const store = new PromptStore(kernel.config);
    const announcer = new PromptAnnouncer(
      new RunningFerrets(needs.ferrets, needs.conversation, () => String(kernel.ids.mint('writing'))),
      () => store.text(),
      writingChangedMessage(kernel.identity.binaries.client),
    );
    announceOnChange(kernel.config, announcer, kernel.log);
    return {
      routes: writingRoutes(store),
      hooks: {
        'launch.parts': () => [
          { id: 'writing', item: writingParts(() => store.text(), kernel.identity.binaries.client) },
        ],
      },
    };
  },
});
