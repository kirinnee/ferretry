import { describeGrantRefusal, ferretOf, grantRefusalCode, STEP_UP_REQUIRED_CODE } from '@ferretry/core-gate/contract';
import { type ApiResponse, type CallContext, jsonResponse } from '@ferretry/kernel/contract';
import { rawAnswer, serveEndpoints } from '@ferretry/kernel/manifest';
import { type GhRunRequest, GIT_ACCOUNT_CAPS, GitGhEndpoints } from '../../../contract/index.ts';
import { type GhActsConfig, ghActsRoutes } from '../../lib/gh-acts-page.ts';
import { ghHelpArgs } from '../../lib/gh-format.ts';
import { actorOf } from '../../routes.ts';
import { mergeActOf } from '../merge-consent/target.ts';
import { type GhRunner, MAX_REFUSAL_LENGTH, type PinnedMerge } from './gh-runner.ts';

/** Why this person may not merge from here yet; `undefined`: they may, and the passkey of their device is claimed for it. */
function mergeRefusal(call: CallContext): ApiResponse | undefined {
  const demand = GIT_ACCOUNT_CAPS.letThrough;
  const decision = call.governance?.decide(demand) ?? { allowed: false, refusal: 'undetermined' as const };
  if (!decision.allowed)
    return jsonResponse(
      {
        error: describeGrantRefusal(demand, decision.refusal, 'fy'),
        code: grantRefusalCode(decision.refusal),
        ...(decision.refusal === 'step-up-required' ? { demand: { capability: 'secrets', axis: 'configure' } } : {}),
      },
      403,
    );
  if (call.governance?.governed === true && call.claimStepUp?.() !== true)
    return jsonResponse(
      {
        error: 'Merging from this device needs a passkey confirmation.',
        code: STEP_UP_REQUIRED_CODE,
        demand: { capability: 'secrets', axis: 'configure' },
      },
      403,
    );
  return undefined;
}

/** What the person is asked: a merge names its pull request in the title and its commit under it. */
function askWords(command: string, merge: PinnedMerge | undefined): { readonly act: string; readonly words: string } {
  if (merge === undefined)
    return { act: `to run “gh ${command}”`, words: 'It runs once, as the GitHub account of this folder.' };
  const { repo, number, sha, skipsRules } = merge;
  return {
    act: `to merge pull request ${String(number)} of ${repo}${skipsRules ? ', past its rules' : ''}`,
    words: `It merges the pull request at commit ${sha.slice(0, 7)}, once, as the GitHub account of this folder. With another commit by then nothing is merged, and the ferret asks anew.`,
  };
}

/** `POST /v1/git-accounts/gh/run`: Ferretry's `gh`. A refusal is a 200 `{refused}`: a sentence for the caller to print. */
function ghRunRoutes(runner: Pick<GhRunner, 'run'>) {
  /** The command as a person's own run. `letThrough`: their yes to one a ferret was refused, with its rows open for this run. */
  const asPerson = async (call: CallContext, request: GhRunRequest, letThrough?: { readonly gone: () => void }) => {
    // Help text merges nothing: the runner reads it as help, so no merge authority or passkey is asked for it.
    const merging = ghHelpArgs(request.argv) === undefined && mergeActOf(request.argv) !== undefined;
    const no = merging ? mergeRefusal(call) : undefined;
    if (no !== undefined) return { no };
    const caller = {
      actor: actorOf(call),
      ...(merging ? { personMerge: true as const } : {}),
      ...(letThrough === undefined ? {} : { letThrough: true as const, gone: letThrough.gone }),
    };
    return { answer: await runner.run(caller, request) };
  };
  return serveEndpoints(GitGhEndpoints, {
    run: async ({ call, body: request }) => {
      const ferret = ferretOf(call);
      if (ferret === undefined) {
        const { no, answer } = await asPerson(call, request);
        return no === undefined ? answer : rawAnswer(no);
      }
      const wouldPass = (command: string, merge?: PinnedMerge) =>
        call.wouldPass?.({
          ...askWords(command, merge),
          capability: GIT_ACCOUNT_CAPS.letThrough,
          longest: MAX_REFUSAL_LENGTH,
          run: async yes => {
            const held = merge === undefined ? request : { ...request, argv: [...merge.argv] };
            const over: { gone?: true } = {};
            const { no, answer } = await asPerson(yes, held, {
              gone: () => {
                over.gone = true;
              },
            });
            return no ?? jsonResponse({ ...answer, ...over });
          },
        });
      return await runner.run({ actor: actorOf(call), ferret, wouldPass }, request);
    },
  });
}

/** Every route about `gh`: Ferretry's own `gh` run, and the page "GitHub" that says what ferrets may do with it. */
export const ghRoutes = (runner: Pick<GhRunner, 'run'>, config: GhActsConfig) => ({
  ...ghRunRoutes(runner),
  ...ghActsRoutes(config),
});
