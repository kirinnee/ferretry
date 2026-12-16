/**
 * `fy merge grant|revoke|grants` (owner decision, point 21): the owner says which LEAD ferrets may merge, in which project, for
 * their session. The daemon decides everything (only the owner may call these routes; a helper is refused); this file only
 * sends the words and prints the answer.
 */
import type { CliContext, VerbHandler, VerbInvocation } from '@ferretry/kernel/manifest';
import { type MergeGrant, type MergeGrantsAnswer, MergeGrantsAnswerSchema } from '../contract/index.ts';
import type manifest from '../manifest.ts';

const OK = 0;
const FAILED = 1;
const USAGE = 2;

const sentenceOf = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));
const describe = (grant: MergeGrant): string =>
  `${grant.ferret}  project ${grant.project}  given by ${grant.by} at ${grant.at}`;

export function mergeVerbs(context: CliContext<typeof manifest>): {
  readonly 'merge grant': VerbHandler;
  readonly 'merge revoke': VerbHandler;
  readonly 'merge grants': VerbHandler;
} {
  const { client, io } = context;
  const show = (invocation: VerbInvocation, answer: MergeGrantsAnswer, said: string): number => {
    if (invocation.options.json === true) io.out(JSON.stringify(answer, null, 2));
    else
      io.out(
        answer.grants.length === 0
          ? `${said}\nNo ferret may merge now.`
          : `${said}\n${answer.grants.map(describe).join('\n')}`,
      );
    return OK;
  };
  const named = (invocation: VerbInvocation): string | undefined => {
    const ferret = invocation.args[0]?.trim() ?? '';
    return ferret === '' ? undefined : ferret;
  };
  const call = async (run: () => Promise<unknown>): Promise<MergeGrantsAnswer | undefined> => {
    try {
      return MergeGrantsAnswerSchema.parse(await run());
    } catch (cause) {
      io.err(sentenceOf(cause));
      return undefined;
    }
  };
  return {
    'merge grant': async invocation => {
      const ferret = named(invocation);
      if (ferret === undefined) {
        io.err('name the lead ferret: `fy merge grant <ferret> [--project <id>]`');
        return USAGE;
      }
      const project = invocation.options.project;
      const answer = await call(() =>
        client.call<unknown>('PUT /v1/git-accounts/merge-grants/:ferret', {
          params: { ferret },
          body: typeof project === 'string' && project !== '' ? { project } : {},
          headers: { 'x-fy-request-id': crypto.randomUUID() },
        }),
      );
      return answer === undefined
        ? FAILED
        : show(invocation, answer, `${ferret} may now merge, until you take it back or its session ends.`);
    },
    'merge revoke': async invocation => {
      const ferret = named(invocation);
      if (ferret === undefined) {
        io.err('name the ferret: `fy merge revoke <ferret>`');
        return USAGE;
      }
      const answer = await call(() =>
        client.call<unknown>('DELETE /v1/git-accounts/merge-grants/:ferret', {
          params: { ferret },
          headers: { 'x-fy-request-id': crypto.randomUUID() },
        }),
      );
      return answer === undefined ? FAILED : show(invocation, answer, `${ferret} may not merge.`);
    },
    'merge grants': async invocation => {
      const answer = await call(() => client.call<unknown>('GET /v1/git-accounts/merge-grants'));
      return answer === undefined ? FAILED : show(invocation, answer, 'Leads that may merge:');
    },
  };
}
