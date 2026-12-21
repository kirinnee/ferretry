import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { StatePort, Log } from '@ferretry/kernel/contract';
import { MCP_TOKEN_BINDINGS_STATE } from '../../../contract/index.ts';
import { runningWrapperLaunches } from '../../adapters/wrapper-launches.ts';
import type { McpLaunchPartsDeps } from '../../lib/launch-parts.ts';
import { TokenLaunchBindings } from '../../lib/token-bindings.ts';
import type { WrapperLaunch } from '../../lib/wrapper/launch.ts';

/** The helper uses the same durable launch receipt as the wrapper coordinator. Missing history authorizes nothing. */
export function tokenBindingsFeature(
  state: StatePort,
  ferrets: Pick<FerretsApi, 'list' | 'handle' | 'launchRecord'>,
  log: Pick<Log, 'warn'>,
): NonNullable<McpLaunchPartsDeps['tokenBindings']> & {
  commit(ferret: string, attempt: string, launchId: string): Promise<boolean>;
  recover(launch: WrapperLaunch): Promise<void>;
  stopped(ferret: string): Promise<void>;
} {
  const bindings = new TokenLaunchBindings({
    read: async () => {
      const read = await state.read(MCP_TOKEN_BINDINGS_STATE);
      if (!read.ok) throw new Error('token binding history is unreadable');
      return read.value ?? { format: 1, launches: {} };
    },
    write: file => state.write(MCP_TOKEN_BINDINGS_STATE, file),
  });
  return {
    prepared: (ferret, received, attempt) => bindings.prepared(ferret, received, attempt, received.size > 0),
    commit: async (ferret, attempt, launchId) => {
      return await bindings.commit(ferret, attempt, launchId).catch(() => {
        log.warn('The MCP token helper cannot serve this launch until its binding history is saved.');
        return false;
      });
    },
    recover: async launch => {
      await bindings.recover(launch).catch(() => log.warn('The MCP token helper binding promotion will be retried.'));
    },
    stopped: ferret => bindings.stopped(ferret),
    committed: async subject => {
      const current = (await runningWrapperLaunches(ferrets)).find(launch => launch.id === subject.ferret);
      if (current !== undefined) await bindings.recover(current);
      return await bindings.committed(subject.ferret, current?.launchId);
    },
  };
}
