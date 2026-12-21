/**
 * `fy merge grant|revoke|grants`: the per-session grants these verbs gave have ended (D18: leave to merge is the owner's word on a
 * TOPIC, `fy topic autonomy <id> own`). `grant` says so; `grants` lists the old records, which allow nothing; `revoke` deletes
 * one. The daemon decides everything; this file only sends the words and prints the answer.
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
          ? `${said}\nNo old session grant records.`
          : `${said}\nOld records, none of which allows anything:\n${answer.grants.map(describe).join('\n')}`,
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
        io.err('name the ferret: `fy merge grant <ferret>`');
        return USAGE;
      }
      // The daemon answers with what replaced it; there is nothing to print on success, because there is none.
      await call(() =>
        client.call<unknown>('PUT /v1/git-accounts/merge-grants/:ferret', {
          params: { ferret },
          body: {},
          headers: { 'x-fy-request-id': crypto.randomUUID() },
        }),
      );
      return FAILED;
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
      return answer === undefined ? FAILED : show(invocation, answer, `Deleted the old record of ${ferret}.`);
    },
    'merge grants': async invocation => {
      const answer = await call(() => client.call<unknown>('GET /v1/git-accounts/merge-grants'));
      return answer === undefined
        ? FAILED
        : show(invocation, answer, 'Per-session merge grants have ended; leave to merge is per topic.');
    },
  };
}
