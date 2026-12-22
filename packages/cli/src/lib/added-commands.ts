import { AddedCommandListSchema, CommandAnswerSchema } from '@ferretry/kernel/contract';
import { declaredSwitches, flagNames, parseArgs } from './argv.ts';
import type { ClientDeps, Surfaces } from './client.ts';
import { inPane } from './credential.ts';
import { renderVerbHelp } from './help.ts';
import { lazyClient } from './lazy-client.ts';
import { undeclaredOption } from './option-guard.ts';
import { resolveVerb, type VerbTable } from './verbs.ts';
import type { CliWorld } from './world.ts';

/** Only explicit x-<plugin> commands discover dynamic declarations. Ordinary commands keep their offline path. */
export async function runAddedCommand(
  tokens: readonly string[],
  world: CliWorld,
  asOwner: boolean,
  surfaces: Surfaces,
): Promise<number> {
  const paned = inPane(world.environment);
  let opened: Promise<ClientDeps> | undefined;
  const deps = (): Promise<ClientDeps> =>
    (opened ??= world.connect({ asOwner }).then(connection => ({
      transport: connection.transport,
      inventory: connection.inventory,
      surfaces,
      inPane: paned,
      binary: world.identity.binary,
    })));
  const client = lazyClient(deps, 'plugin-host', surfaces, paned);
  const listed = AddedCommandListSchema.parse(await client.call('GET /v1/plugins/commands'));
  const table: VerbTable = {
    conflicts: [],
    entries: listed.plugins.flatMap(({ id, commands }) =>
      commands.map(command => ({
        owner: id,
        line: command.verb,
        words: command.verb.split(' '),
        summary: command.summary,
        args: command.args,
        options: command.options,
      })),
    ),
  };
  const resolved = resolveVerb(table, tokens);
  if (resolved.kind !== 'verb') {
    world.io.err('There is no running added command with those words.\n');
    return 2;
  }
  const { entry, rest } = resolved;
  const separator = rest.indexOf('--');
  if (rest.slice(0, separator === -1 ? rest.length : separator).some(word => word === '--help' || word === '-h')) {
    world.io.out(`${renderVerbHelp(world.identity.binary, entry, table)}\n`);
    return 0;
  }
  const invocation = parseArgs(rest, declaredSwitches(entry.options));
  const stray = undeclaredOption('added-plugin', entry.line, entry.options, invocation);
  const missing = entry.options?.find(
    option => option.required === true && !flagNames(option.flag).some(name => invocation.options[name] !== undefined),
  );
  if (stray !== undefined || missing !== undefined) {
    world.io.err(
      `${stray === undefined ? `required option ${missing!.flag} is missing` : `unknown option ${stray}`}\n`,
    );
    return 2;
  }
  const answer = CommandAnswerSchema.parse(
    await client.call('POST /v1/plugins/added/:id/command', {
      params: { id: entry.owner },
      body: { name: entry.line, args: invocation.args, options: invocation.options },
      headers: { 'x-fy-request-id': crypto.randomUUID() },
    }),
  );
  world.io.out(answer.out);
  world.io.err(answer.err);
  return answer.code;
}
