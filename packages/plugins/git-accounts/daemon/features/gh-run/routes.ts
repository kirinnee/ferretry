import { describeGrantRefusal, ferretOf, grantRefusalCode, STEP_UP_REQUIRED_CODE } from '@ferretry/core-gate/contract';
import { jsonResponse } from '@ferretry/kernel/contract';
import { rawAnswer, serveEndpoints } from '@ferretry/kernel/manifest';
import { GIT_ACCOUNT_CAPS, GitGhEndpoints } from '../../../contract/index.ts';
import { type GhActsConfig, ghActsRoutes } from '../../lib/gh-acts-page.ts';
import { ghHelpArgs } from '../../lib/gh-format.ts';
import { actorOf } from '../../routes.ts';
import { mergeActOf } from '../merge-consent/target.ts';
import type { GhRunner } from './gh-runner.ts';

/** `POST /v1/git-accounts/gh/run`: Ferretry's `gh`. A refusal is a 200 `{refused}`: a sentence for the caller to print. */
function ghRunRoutes(runner: Pick<GhRunner, 'run'>) {
  return serveEndpoints(GitGhEndpoints, {
    run: async ({ call, body: request }) => {
      const ferret = ferretOf(call);
      // Help text merges nothing: the runner reads it as help, so no merge authority or passkey is asked for it.
      const merging = ghHelpArgs(request.argv) === undefined && mergeActOf(request.argv) !== undefined;
      if (ferret === undefined && merging) {
        const demand = GIT_ACCOUNT_CAPS.configure;
        const decision = call.governance?.decide(demand) ?? { allowed: false, refusal: 'undetermined' as const };
        if (!decision.allowed) {
          const error = describeGrantRefusal(demand, decision.refusal, 'fy');
          return rawAnswer(
            jsonResponse(
              {
                error,
                code: grantRefusalCode(decision.refusal),
                ...(decision.refusal === 'step-up-required'
                  ? { demand: { capability: 'secrets', axis: 'configure' } }
                  : {}),
              },
              403,
            ),
          );
        }
        if (call.governance?.governed === true && call.claimStepUp?.() !== true)
          return rawAnswer(
            jsonResponse(
              {
                error: 'Merging from this device needs a passkey confirmation.',
                code: STEP_UP_REQUIRED_CODE,
                demand: { capability: 'secrets', axis: 'configure' },
              },
              403,
            ),
          );
      }
      return await runner.run(
        {
          actor: actorOf(call),
          ...(ferret === undefined
            ? merging
              ? { personMerge: true as const }
              : {}
            : {
                ferret,
                wouldPass: (command: string) =>
                  call.wouldPass?.({
                    act: `to run “gh ${command}”`,
                    words: 'It runs once, as the GitHub account of this folder.',
                    instead: { method: 'POST', path: '/v1/git-accounts/gh/let', body: request },
                  }),
              }),
        },
        request,
      );
    },
    // A yes on the card a ferret asked for: the one refused command, run as the owner's own, with its rows open for this run.
    let: async ({ call, body: request }) =>
      await runner.run(
        {
          actor: actorOf(call),
          letThrough: true,
          ...(mergeActOf(request.argv) === undefined ? {} : { personMerge: true as const }),
        },
        request,
      ),
  });
}

/** Every route about `gh`: Ferretry's own `gh` run, and the page "GitHub" that says what ferrets may do with it. */
export const ghRoutes = (runner: Pick<GhRunner, 'run'>, config: GhActsConfig) => ({
  ...ghRunRoutes(runner),
  ...ghActsRoutes(config),
});
