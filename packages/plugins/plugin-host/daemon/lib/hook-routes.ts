import { ApiError, jsonResponse, parseBody, type CallContext } from '@ferretry/kernel/contract';
import { PluginHostIdSchema } from '../../contract/wire.ts';
import { HookCallSchema } from './daemon-hooks.ts';
import type { LiveDaemonHooks } from './live-hooks.ts';

const CommandCall = HookCallSchema.options[0].omit({ kind: true });

/** A single governed route family for `fy x-<id>`; only running approved commands can dispatch. */
export function addedHookRoutes(live: LiveDaemonHooks) {
  return {
    'GET /v1/plugins/commands': async () =>
      jsonResponse({
        plugins: live.declarations().map(({ id, hooks }) => ({ id, commands: hooks.commands })),
      }),
    'POST /v1/plugins/added/:id/command': async (call: CallContext) => {
      const parsed = PluginHostIdSchema.safeParse(call.params.get('id'));
      if (!parsed.success) throw new ApiError(404, 'there is no running added command', 'plugin_command_not_found');
      const id = parsed.data;
      const command = await parseBody(call.request, CommandCall, { maxBytes: 1_000_000 });
      if (
        !live
          .declarations()
          .some(entry => entry.id === id && entry.hooks.commands.some(decl => decl.verb === command.name))
      )
        throw new ApiError(404, 'there is no running added command', 'plugin_command_not_found');
      return jsonResponse(await live.command(id, { kind: 'command', ...command }));
    },
  };
}
