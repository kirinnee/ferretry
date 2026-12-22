import type { DeviceSync } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { ConversationFollowFerret } from '../../contract/index.ts';

/** `conversation.follow-ferret`, its reader fetched on the first follow: the chat's own code is not in the first load. */
export const followFerretFor = (
  client: PluginClient,
  deviceSync?: () => DeviceSync | undefined,
): ConversationFollowFerret => ({
  follow: (ferretId, listener, gone) => {
    let stop: (() => void) | undefined;
    let stopped = false;
    void import('../chat/follow-ferret.ts').then(
      module => {
        if (!stopped) stop = module.followFerret(client, ferretId, listener, gone, undefined, deviceSync);
      },
      (failure: unknown) => console.warn(`conversation: a ferret could not be followed: ${String(failure)}`),
    );
    return () => {
      stopped = true;
      stop?.();
    };
  },
});
