import type { CliContext, VerbHandler, VerbInvocation } from '@ferretry/kernel/manifest';
import { RegistryRunResultSchema, RegistryToolSchema } from '../../contract/registry-run.ts';

/** The CLI sends a constrained execution request; no verb can retrieve a registry credential. */
const FAILED = 1;
const USAGE = 2;

/** The words after the first `--` are the program's; those before it are `fy`'s. */
function split(invocation: VerbInvocation): { readonly mine: readonly string[]; readonly theirs: readonly string[] } {
  const words = invocation.words ?? [...invocation.args];
  const at = words.indexOf('--');
  return at < 0 ? { mine: words, theirs: [] } : { mine: words.slice(0, at), theirs: words.slice(at + 1) };
}

export function registryVerbs(
  context: Pick<CliContext<never>, 'client' | 'io'>,
): Readonly<Record<string, VerbHandler>> {
  const { client, io } = context;
  return {
    'account run': async invocation => {
      const { mine, theirs } = split(invocation);
      const unknown = Object.keys(invocation.options).find(name => name !== 'registry');
      if (unknown !== undefined) {
        io.err(`unknown option --${unknown} for account run\n`);
        return USAGE;
      }
      const tool = RegistryToolSchema.safeParse(mine[0]);
      const flag = mine.indexOf('--registry');
      const registry = flag < 0 ? undefined : mine[flag + 1];
      if (!tool.success || (flag >= 0 && registry === undefined)) {
        io.err('usage: fy account run <npm|docker> [--registry <host>] -- <arguments>\n');
        return USAGE;
      }
      try {
        const answer = RegistryRunResultSchema.parse(
          await client.call<unknown>('POST /v1/account-run', {
            body: { tool: tool.data, ...(registry === undefined ? {} : { registry }), args: theirs },
          }),
        );
        if (answer.status === 'refused') {
          io.err(`${answer.why}\n`);
          return FAILED;
        }
        if (answer.status === 'waiting') {
          io.err(`${answer.why} (request ${answer.request})\n`);
          return FAILED;
        }
        if (answer.stdout !== '') io.out(answer.stdout);
        if (answer.stderr !== '') io.err(answer.stderr);
        return answer.outcome === 'exited' ? (answer.exitCode ?? FAILED) : FAILED;
      } catch (error) {
        io.err(`${error instanceof Error ? error.message : 'the daemon did not answer'}\n`);
        return FAILED;
      }
    },
  };
}
