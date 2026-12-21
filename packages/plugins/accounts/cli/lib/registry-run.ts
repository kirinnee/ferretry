import type { CliContext, VerbHandler, VerbInvocation } from '@ferretry/kernel/manifest';
import { RegistryCredentialSchema, RegistryRunResultSchema, RegistryToolSchema } from '../../contract/registry-run.ts';

/**
 * `fy account run <npm|docker> [--registry <host>] -- <args>` (W3-3a) and the docker helper's `fy account registry-credential`.
 * The daemon alone decides; nothing here holds a token. The helper reads docker's server URL on stdin and the run's
 * one-time nonce from the environment, and prints docker's credential JSON only when the daemon answered one.
 */
const OK = 0;
const FAILED = 1;
const USAGE = 2;

/** The words after the first `--` are the program's; those before it are `fy`'s. */
function split(invocation: VerbInvocation): { readonly mine: readonly string[]; readonly theirs: readonly string[] } {
  const words = invocation.words ?? [...invocation.args];
  const at = words.indexOf('--');
  return at < 0 ? { mine: words, theirs: [] } : { mine: words.slice(0, at), theirs: words.slice(at + 1) };
}

export function registryVerbs(
  context: Pick<CliContext<never>, 'client' | 'io' | 'env' | 'readText'>,
): Readonly<Record<string, VerbHandler>> {
  const { client, io } = context;
  return {
    'account run': async invocation => {
      const { mine, theirs } = split(invocation);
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
    'account registry-credential': async () => {
      const nonce = context.env?.FY_REGISTRY_NONCE ?? '';
      const serverUrl = ((await context.readText?.('-').catch(() => '')) ?? '').trim();
      if (nonce === '' || serverUrl === '') return FAILED;
      try {
        const credential = RegistryCredentialSchema.parse(
          await client.call<unknown>('POST /v1/account-run/credential', { body: { nonce, serverUrl } }),
        );
        io.out(`${JSON.stringify(credential)}\n`);
        return OK;
      } catch {
        // Docker reads this as "no credential" and goes on anonymously; the reason is the daemon's, never printed here.
        return FAILED;
      }
    },
  };
}
