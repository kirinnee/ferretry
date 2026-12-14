import type { CliContext, VerbHandler } from '@ferretry/kernel/manifest';
import { GitSshAnswerSchema, GitSshRequestSchema } from '../contract/ssh.ts';
import type manifest from '../manifest.ts';
import { runGitSsh } from './adapters/ssh.ts';

export function gitSshVerb(
  context: CliContext<typeof manifest>,
  run: (program: string, argv: readonly string[]) => Promise<number> = runGitSsh,
): VerbHandler {
  return async invocation => {
    const words = invocation.words ?? invocation.args;
    const argv = words[0] === '--' ? words.slice(1) : words;
    const request = GitSshRequestSchema.safeParse({ argv });
    if (!request.success) {
      context.io.err('Refused: the SSH helper needs Git’s SSH arguments.\n');
      return 1;
    }
    const answer = GitSshAnswerSchema.parse(
      await context.client.call<unknown>('POST /v1/git-accounts/ssh/check', { body: request.data }),
    );
    if ('refused' in answer) {
      context.io.err(`${answer.refused}\n`);
      return 1;
    }
    return await run(answer.program, answer.argv);
  };
}
