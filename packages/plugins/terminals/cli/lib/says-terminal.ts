import { TERMINAL_QUERY } from '@ferretry/core-ferrets/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';

/** The client, telling every call the name of the terminal it is typed in, when it has one: the daemon judges for whom it is (docs/agent-tools.md). */
export function saysTerminal(
  client: Pick<PluginClient, 'call'>,
  terminal: string | undefined,
): Pick<PluginClient, 'call'> {
  if (terminal === undefined) return client;
  return {
    call: async (route, init) =>
      await client.call(route, { ...init, query: { ...init?.query, [TERMINAL_QUERY]: terminal } }),
  };
}
