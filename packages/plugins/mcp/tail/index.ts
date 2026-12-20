import type { TailImplementation } from '@ferretry/kernel/contract';
import { childWrapperSpawner } from './adapters/wrapper-child.ts';
import { createWrapperHost } from './lib/wrapper-host.ts';

/**
 * MCP's `tail` half: the service that runs this plugin's wrappers inside the Tail host (FT-22). It has no translator. The host
 * builds it with the way back to the daemon; a host that runs linked from another machine says so, and refuses a token.
 */
export const mcpTailImplementation: TailImplementation = {
  half: 'tail',
  plugin: 'mcp',
  service: context =>
    createWrapperHost({
      spawner: childWrapperSpawner(),
      announce: (topic, body) => context.announce(topic, body),
      say: line => context.say(`mcp: ${line}`),
      linked: context.linked === true,
    }),
};
