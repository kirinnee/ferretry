/** WHAT ONE DAEMON'S SCREENS SHARE: its client and its one outbox, built once from the shell's client (the shell builds a half per daemon). */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { LoopsClient } from './loops-client.ts';
import { ActionOutbox } from './outbox.ts';

export interface LoopsRuntime {
  readonly loops: LoopsClient;
  readonly outbox: ActionOutbox;
}

export const loopsRuntimeOf = (client: PluginClient): LoopsRuntime => {
  const loops = new LoopsClient(client);
  return {
    loops,
    outbox: new ActionOutbox({
      send: (loopId, act, requestId) => loops.act(loopId, act, requestId),
      mint: () => crypto.randomUUID(),
      wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
    }),
  };
};
