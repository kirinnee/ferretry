import type { Cancel, ConfigPort, Log } from '@ferretry/kernel/contract';
import { WRITING_CONFIG } from '../../contract/index.ts';
import type { PromptAnnouncer } from './announcer.ts';

/**
 * Wires the announcer to the FILE: the config watcher fires whenever the version of `writing.yaml` IN EFFECT moves (a
 * hand edit, a Settings or `fy writing` save, `fy config`, a confirmed held edit), and each firing asks the announcer
 * to tell the running ferrets if the prompt really differs from the one last told. An edit held for the owner does not
 * move what is in effect, so the watcher does not hear it; its confirm does.
 */
export function announceOnChange(config: Pick<ConfigPort, 'watch'>, announcer: PromptAnnouncer, log: Log): Cancel {
  return config.watch(WRITING_CONFIG, () => {
    void announcer.announce().then(({ failed }) => {
      for (const entry of failed)
        log.warn(`could not tell ferret ${entry.ferretId} the new writing prompt: ${entry.reason}`);
    });
  });
}
