import { randomUUID } from 'node:crypto';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { StatePort, Log } from '@ferretry/kernel/contract';
import { MCP_TOKEN_BINDINGS_STATE } from '../../../contract/index.ts';
import { runningWrapperLaunches } from '../../adapters/wrapper-launches.ts';
import type { McpLaunchPartsDeps } from '../../lib/launch-parts.ts';
import { TokenLaunchBindings, tokenBindingSubject } from '../../lib/token-bindings.ts';

/** Preparation records names once. Each helper read derives its authorization from Ferrets' current durable launch. */
export function tokenBindingsFeature(
  state: StatePort,
  ferrets: Pick<FerretsApi, 'list' | 'handle' | 'launchRecord'>,
  log: Pick<Log, 'warn'>,
  clock: { nowMs(): number },
): NonNullable<McpLaunchPartsDeps['tokenBindings']> {
  const bindings = new TokenLaunchBindings({
    read: async () => {
      const read = await state.read(MCP_TOKEN_BINDINGS_STATE);
      if (!read.ok) throw new Error('token binding history is unreadable');
      return read.value ?? { format: 2, evidence: [] };
    },
    write: file => state.write(MCP_TOKEN_BINDINGS_STATE, file),
  });
  return {
    preparing: async subject => {
      const at = clock.nowMs();
      const previous = (await runningWrapperLaunches(ferrets)).find(launch => launch.id === subject.ferret)?.launchId;
      return async received => {
        await bindings
          .prepared(
            {
              ferret: subject.ferret,
              attempt: randomUUID(), // the wrapper's own counter restarts with the daemon: never compared across restarts
              at,
              ...(previous === undefined ? {} : { previous }),
              subject: tokenBindingSubject(subject),
              bindings: Object.fromEntries(received),
            },
            await runningWrapperLaunches(ferrets),
          )
          .catch(() => {
            log.warn('The MCP token helper cannot serve this launch: its preparation evidence could not be saved.');
          });
      };
    },
    committed: async subject =>
      bindings.committed((await runningWrapperLaunches(ferrets)).find(launch => launch.id === subject.ferret)),
  };
}
