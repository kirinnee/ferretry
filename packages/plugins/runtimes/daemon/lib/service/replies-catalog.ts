/**
 * How each runtime's replies are talked to, laid over the runtime list (`RuntimeView.channel`, contract/channel.ts).
 *
 * The list itself is made from the files and the tools; this adds what only the harnesses and the machine can say: the
 * runtime file's `channel` key, the protocol the harness declares (`HarnessFacts.protocol`) and whether Live replies is on.
 * A list that is not handed those says nothing about replies: no `channel` is made up.
 *
 * Pure apart from the reads it is handed, like `startable-catalog.ts` beside it.
 */
import type { HarnessProtocolFact, RuntimeChannel } from '@ferretry/core-ferrets/contract';
import { channelViewOf } from '../../../contract/channel.ts';
import { harnessName } from '../../../contract/harness-words.ts';
import type { RuntimeCatalog } from '../../../contract/index.ts';

export interface RepliesSource {
  /** What the runtime's file says (`channel:`), or `undefined` when it says nothing or there is no such file. */
  asked(runtime: string): RuntimeChannel | undefined;
  /** What the harness declares of its own protocol, by harness key. */
  protocol(harness: string): HarnessProtocolFact | undefined;
  /** The machine's Live replies switch. */
  liveOn(): boolean;
}

export function repliesCatalog(catalog: RuntimeCatalog, source: RepliesSource): RuntimeCatalog {
  const liveRepliesOn = source.liveOn();
  return {
    ...catalog,
    runtimes: catalog.runtimes.map(runtime => ({
      ...runtime,
      channel: channelViewOf({
        asked: source.asked(runtime.name),
        harnessKey: runtime.harness,
        displayName: runtime.harnessDisplayName ?? harnessName(runtime.harness),
        protocol: source.protocol(runtime.harness),
        liveRepliesOn,
      }),
    })),
  };
}
