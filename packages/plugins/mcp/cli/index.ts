import { TERMINAL_NAME_ENV } from '@ferretry/core-ferrets/contract';
import { configItemVerbs, implementCli, MCP_ITEM_KEYS, type VerbInvocation } from '@ferretry/kernel/manifest';
import { CHANNEL_LAUNCH_ENV, TOOLS_SERVER_INSTRUCTIONS } from '@ferretry/plugin-runtimes/contract';
import { milliseconds } from '@ferretry/std';
import manifest from '../manifest.ts';
import { serveTools } from './serve.ts';
import { clientServersGateway, McpServersController } from './lib/servers.ts';
import { McpTokenController } from './lib/token.ts';

const on = (invocation: VerbInvocation, name: string): boolean => {
  const value = invocation.options[name];
  return value === true || value === 'true';
};

const text = (invocation: VerbInvocation, name: string): string | undefined => {
  const value = invocation.options[name];
  if (typeof value === 'string') return value;
  return Array.isArray(value) ? (value[value.length - 1] as string | undefined) : undefined;
};

export default implementCli(manifest, {
  build: ({ client, io, stdin, env, readText, confirm, sleep, readEnvironment }) => {
    const items = configItemVerbs({
      collection: 'mcp',
      noun: 'MCP server',
      verbPrefix: 'mcp',
      client,
      io,
      readText,
      confirm,
      keys: MCP_ITEM_KEYS,
    });
    const servers = new McpServersController(
      clientServersGateway(client, env?.[TERMINAL_NAME_ENV]),
      io,
      env?.FY_SESSION_ID,
    );
    const token = new McpTokenController(client, io, env?.FY_SESSION_ID);
    return {
      verbs: {
        'mcp token': async invocation => await token.token(invocation.args[0]),
        'mcp serve': async () =>
          await serveTools({
            client,
            io,
            stdin,
            version: manifest.version,
            instructions: TOOLS_SERVER_INSTRUCTIONS,
            sleep: sleep === undefined ? undefined : async ms => await sleep(milliseconds(ms)),
            channel: readEnvironment?.([CHANNEL_LAUNCH_ENV])[CHANNEL_LAUNCH_ENV] === '1',
          }),
        'mcp ls': async invocation =>
          await servers.list({
            ...(text(invocation, 'session') === undefined ? {} : { session: text(invocation, 'session') as string }),
            machine: on(invocation, 'machine'),
            json: on(invocation, 'json'),
          }),
        'mcp check': async invocation => {
          const target = invocation.args[0];
          if (target === undefined) {
            io.err('name the server to check: `fy mcp check <server>`\n');
            return 2;
          }
          return await servers.check(target, {
            ...(text(invocation, 'session') === undefined ? {} : { session: text(invocation, 'session') as string }),
            ...(text(invocation, 'scope') === undefined ? {} : { scope: text(invocation, 'scope') as string }),
            machine: on(invocation, 'machine'),
            json: on(invocation, 'json'),
          });
        },
        'mcp add': items.add,
        'mcp show': items.show,
        'mcp edit': items.edit,
        'mcp rm': items.rm,
      },
    };
  },
});
