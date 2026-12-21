import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { StatePort, Log } from '@ferretry/kernel/contract';
import { MCP_TOKEN_BINDINGS_STATE } from '../../../contract/index.ts';
import { runningWrapperLaunches } from '../../adapters/wrapper-launches.ts';
import type { McpLaunchPartsDeps } from '../../lib/launch-parts.ts';
import { TokenLaunchBindings } from '../../lib/token-bindings.ts';

/** The helper uses the same durable launch receipt as the wrapper coordinator. Missing history authorizes nothing. */
export function tokenBindingsFeature(
  state: StatePort,
  ferrets: Pick<FerretsApi, 'list' | 'handle' | 'launchRecord'>,
  log: Pick<Log, 'warn'>,
): NonNullable<McpLaunchPartsDeps['tokenBindings']> & {
  commit(ferret: string, attempt: string, launchId: string): Promise<void>;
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
    prepared: (ferret, received, attempt) => bindings.prepared(ferret, received, attempt),
    commit: async (ferret, attempt, launchId) => {
      await bindings
        .commit(ferret, attempt, launchId)
        .catch(() => log.warn('The MCP token helper cannot serve this launch until its binding history is saved.'));
    },
    committed: async subject => {
      const current = (await runningWrapperLaunches(ferrets)).find(launch => launch.id === subject.ferret);
      return await bindings.committed(subject.ferret, current?.launchId);
    },
  };
}
