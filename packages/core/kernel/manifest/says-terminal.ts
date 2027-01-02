import { TERMINAL_QUERY } from '../contract/terminal-name.ts';
import type { PluginClient } from './implement.ts';

/** The client, telling every call the name of the terminal it is typed in, when it has one: the daemon judges for whom it is (docs/pack-mode.md). */
export function saysTerminal<C extends Pick<PluginClient, 'call'>>(client: C, terminal: string | undefined): C {
  if (terminal === undefined) return client;
  const call: PluginClient['call'] = async (route, init) =>
    await client.call(route, { ...init, query: { ...init?.query, [TERMINAL_QUERY]: terminal } });
  return { ...client, call };
}
