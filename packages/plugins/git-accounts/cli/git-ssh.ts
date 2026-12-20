import type { CliContext, VerbHandler } from '@ferretry/kernel/manifest';
import { GitSshAnswerSchema, GitSshAskAnswerSchema, type GitSshRequest, GitSshRequestSchema } from '../contract/ssh.ts';
import type manifest from '../manifest.ts';
import { type GitSshOptions, runGitSsh } from './adapters/ssh.ts';
import type { RefChange } from './push-commands.ts';

/** How long the helper waits to tell the daemon about a finished push before it lets git go on. */
const NUDGE_MS = 2_000;

async function nudge(context: CliContext<typeof manifest>, request: GitSshRequest, waitMs: number): Promise<void> {
  const deadline = AbortSignal.timeout(waitMs);
  try {
    await Promise.race([
      context.client.call<unknown>('POST /v1/git-accounts/ssh/pushed', { body: request }),
      new Promise<void>(resolve => {
        deadline.addEventListener('abort', () => resolve(), { once: true });
      }),
    ]);
  } catch {
    // best effort
  }
}

export function gitSshVerb(
  context: CliContext<typeof manifest>,
  run: (program: string, argv: readonly string[], options?: GitSshOptions) => Promise<number> = runGitSsh,
  nudgeMs = NUDGE_MS,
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
    const code = await run(
      answer.program,
      answer.argv,
      answer.protect === undefined && answer.createOnly === undefined
        ? undefined
        : {
            ...(answer.createOnly === undefined ? {} : { createOnly: answer.createOnly }),
            ...(answer.protect === undefined
              ? {}
              : {
                  protect: answer.protect,
                  ask: async (change: RefChange) => {
                    const said = GitSshAskAnswerSchema.parse(
                      await context.client.call<unknown>('POST /v1/git-accounts/ssh/ask', {
                        body: { ...request.data, ...change },
                      }),
                    );
                    return 'refused' in said ? said.refused : undefined;
                  },
                }),
          },
    );
    // The push already happened: a nudge to the PR look is best effort, short, and never changes the exit status.
    if (code === 0 && answer.pushed === true) await nudge(context, request.data, nudgeMs);
    return code;
  };
}
