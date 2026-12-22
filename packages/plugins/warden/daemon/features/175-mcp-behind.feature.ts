import type { FerretId } from '@ferretry/core-ferrets/contract';
import { StateMachineMembers } from '../adapters/index.ts';
import { McpBehind } from '../lib/mcp-behind.ts';
import type { WardenContext } from './shared.ts';
import type { WardenFeature } from './types.ts';

/** Where what is listed is kept, inside the Warden's state file. */
const MCP_BEHIND_REF = 'warden:mcp-behind';

function register({ host, kernel, ferrets }: Pick<WardenContext, 'host' | 'kernel' | 'ferrets'>) {
  const behind = new McpBehind({
    ferret: async id => {
      const found = await ferrets.get(id as FerretId);
      if (found !== undefined) return found;
      return (await ferrets.rosterComplete?.()) === true ? 'gone' : undefined;
    },
    serverGone: async server => {
      const connections = await host.mcp?.()?.connections();
      if (connections === undefined) return false;
      const connection = connections.find(one => one.component === server);
      return connection === undefined || connection.state === 'needs-sign-in';
    },
    store: new StateMachineMembers(kernel.state, MCP_BEHIND_REF),
    log: (event, data) => kernel.log.info(event, data),
  });
  const failed = (): void => kernel.log.warn('warden.mcp_behind_failed', {});
  host.behindListeners?.push(async event => await behind.behind(event).catch(failed));
  host.launchListeners?.push(ferret => void behind.launched(ferret).catch(failed));

  return { bindings: { mcpOutdated: async () => await behind.list() } };
}

export default {
  id: 'mcp-behind',
  register: context => {
    const { bindings } = register(context);
    Object.assign(context.late, bindings);
    return {};
  },
} satisfies WardenFeature;
