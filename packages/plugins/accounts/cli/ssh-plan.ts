import type { CliContext, VerbHandler } from '@ferretry/kernel/manifest';
import { SshPlanAnswerSchema, SshPlanRequestSchema } from '../contract/routes/index.ts';
import type manifest from '../manifest.ts';

/** One word for `sh`, always single-quoted: the shim `eval`s this line, so every word is data. */
export const shellWord = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

/**
 * `fy ssh-plan -- <ssh arguments>`: the half of Ferretry's `ssh` shim that asks the daemon. It prints ONE line, the program and its
 * arguments as single-quoted words, for the shim to `exec`; a refusal is a sentence on stderr and exit 1. Nothing is run here, so the
 * program the ferret sees running is the real `ssh`.
 */
export function sshPlanVerb(context: CliContext<typeof manifest>): VerbHandler {
  return async invocation => {
    // Everything after `--` is ssh's own and never an option of this verb: an option here was typed before it.
    const [option] = Object.entries(invocation.options);
    if (option !== undefined) {
      const [name, value] = option;
      context.io.err(
        `error: unknown option '${value === false ? '--no-' : name.length === 1 ? '-' : '--'}${name}'; ssh's own arguments go after --\n`,
      );
      return 2;
    }
    const words = invocation.words ?? invocation.args;
    const argv = words[0] === '--' ? words.slice(1) : words;
    const request = SshPlanRequestSchema.safeParse({ argv });
    if (!request.success) {
      context.io.err('Refused: ssh was given more arguments than Ferretry reads.\n');
      return 1;
    }
    const answer = SshPlanAnswerSchema.parse(
      await context.client.call<unknown>('POST /v1/ssh-plan', { body: request.data }),
    );
    if (answer.kind === 'refused') {
      context.io.err(`${answer.message}\n`);
      return 1;
    }
    const run = answer.kind === 'pass' ? argv : answer.argv;
    context.io.out(`${[answer.program, ...run].map(shellWord).join(' ')}\n`);
    return 0;
  };
}
