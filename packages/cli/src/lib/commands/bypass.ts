/**
 * `fy bypass [code] --why "<one sentence>"`: a ferret asks the owner for the very call that was just refused it (docs/bypass.md). The refusal
 * carries this line ready. The daemon holds the call: nothing but the code and the reason is sent, so what runs is what was refused.
 */
import { BypassAskAnswerSchema } from '@ferretry/kernel/contract/bypass';
import { optionText } from '../argv.ts';
import { DaemonRefusal, EXIT, ShellError } from '../errors.ts';
import type { ShellVerb } from '../shell-context.ts';

const KERNEL = 'kernel';
const BYPASS_ROUTE = 'POST /v1/bypass';

export const bypassVerb: ShellVerb = async ctx => {
  const { io, identity } = ctx.world;
  const why = optionText(ctx.invocation, 'why')?.trim() ?? '';
  if (why === '')
    throw new ShellError(
      `say why in one sentence the owner reads: ${identity.binary} bypass <code> --why "<one sentence>"`,
      EXIT.usage,
    );
  const code = ctx.invocation.args[0];
  const answer = BypassAskAnswerSchema.safeParse(
    await ctx
      .client(KERNEL)
      .call(BYPASS_ROUTE, { body: { why, ...(code === undefined ? {} : { code }) } })
      .catch((error: unknown) => {
        if (error instanceof DaemonRefusal && error.code === 'unknown_route')
          throw new ShellError(
            `the Ferretry on this machine is older than this ${identity.binary}: update it, then ask again`,
          );
        throw error;
      }),
  );
  if (!answer.success) throw new ShellError('the daemon answered in a shape this fy does not read');
  io.out(`${answer.data.told}\n`);
  return EXIT.ok;
};
