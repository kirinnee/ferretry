import { TERMINAL_QUERY } from '@ferretry/core-ferrets/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { TerminalsEndpoints } from '../../contract/index.ts';

/** The two calls that open something a start can be typed in or run in. */
const OPENS: ReadonlySet<string> = new Set([TerminalsEndpoints.startJob.key, TerminalsEndpoints.tools.key]);

/** The client, telling those two calls the name of the terminal this is typed in, when it has one (docs/pack-mode.md). */
export function saysTerminal(
  client: Pick<PluginClient, 'call'>,
  terminal: string | undefined,
): Pick<PluginClient, 'call'> {
  if (terminal === undefined) return client;
  return {
    call: async (route, init) =>
      await client.call(
        route,
        OPENS.has(route) ? { ...init, query: { ...init?.query, [TERMINAL_QUERY]: terminal } } : init,
      ),
  };
}
