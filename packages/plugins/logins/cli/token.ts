import type { CliContext, VerbHandler } from '@ferretry/kernel/manifest';
import type manifest from '../manifest.ts';
import {
  LoginTokenCodeRequestSchema,
  LoginTokenCodeResponseSchema,
  LoginTokenStartResponseSchema,
} from '../contract/index.ts';

/** The route keys the manifest declares; a typo is a type error, not a 404. */
const START = 'POST /v1/logins/:loginId/token/start' as const;
const CODE = 'POST /v1/logins/:loginId/token/code' as const;

/**
 * `fy login token claude <id>`: sign a Claude login in with a 1-YEAR token (`claude setup-token`) instead of a sign-in that
 * has to be renewed. The daemon runs `setup-token` on a private terminal; this verb only carries the two human steps:
 *
 * 1. it prints the sign-in link the daemon read from Claude;
 * 2. it asks for the code the page shows, WITHOUT echoing it, and posts it in a body.
 *
 * The token is never here: the daemon files it in the Vault and the answer says only whether that worked. The code is
 * held for the one call and printed nowhere.
 */
export function tokenVerbs(ctx: CliContext<typeof manifest>): Readonly<Record<'login token claude', VerbHandler>> {
  return {
    'login token claude': async invocation => {
      const loginId = invocation.args[0];
      if (loginId === undefined || loginId === '') {
        ctx.io.err('Name the new login: fy login token claude <id>\n');
        return 1;
      }
      if (ctx.promptHidden === undefined) {
        ctx.io.err('This needs a terminal to type the code into. Run it in one, or sign in from the app.\n');
        return 1;
      }
      try {
        const started = LoginTokenStartResponseSchema.parse(
          await ctx.client.call(START, { params: { loginId }, body: {} }),
        );
        ctx.io.out(
          `Open this link, sign in, and copy the code the page shows:\n\n${started.url}\n\n` +
            'This makes a 1-year token for ferrets. It works for inference only (no Remote Control, no Chrome).\n',
        );
        const code = (await ctx.promptHidden('Paste the code here (it is not shown): '))?.trim();
        if (code === undefined || code === '') {
          ctx.io.err('No code was entered, so nothing was changed. The link expires in a few minutes.\n');
          return 1;
        }
        const body = LoginTokenCodeRequestSchema.parse({ code });
        const answer = LoginTokenCodeResponseSchema.parse(await ctx.client.call(CODE, { params: { loginId }, body }));
        if (!answer.ok) {
          ctx.io.err(`${answer.reason}\n`);
          return 1;
        }
        ctx.io.out(`Done: login ${loginId} is signed in with a 1-year token, kept in the Vault.\n`);
        return 0;
      } catch (error) {
        ctx.io.err(`${error instanceof Error ? error.message : 'the token sign-in failed'}\n`);
        return 1;
      }
    },
  };
}
