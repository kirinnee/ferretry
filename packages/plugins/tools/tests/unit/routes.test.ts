import { expect, test } from 'bun:test';
import type { CallContext } from '@ferretry/kernel/contract';
import { ToolsEndpoints } from '../../contract/index.ts';
import { toolRoutes } from '../../daemon/routes.ts';

const routes = toolRoutes({} as never, {} as never, {} as never, {} as never, async () => [], {} as never, {} as never);

test('every named route keeps the stricter ToolName and InstallName gate before reaching a service', async () => {
  for (const [key, params, part] of [
    [ToolsEndpoints.package.key, { tool: 'Not_A_Name' }, 'tool'],
    [ToolsEndpoints.show.key, { tool: 'a'.repeat(49) }, 'tool'],
    [ToolsEndpoints.remove.key, { tool: 'Not_A_Name', install: 'work' }, 'tool'],
    [ToolsEndpoints.remove.key, { tool: 'aws', install: 'Not_A_Name' }, 'install'],
  ] as const) {
    const call = {
      params: new Map(Object.entries(params)),
      request: { query: new Map() },
    } as unknown as CallContext;
    await expect(routes[key](call)).rejects.toMatchObject({
      status: 400,
      code: 'invalid',
      message: `the ${part} in the path is not usable`,
    });
  }
});
