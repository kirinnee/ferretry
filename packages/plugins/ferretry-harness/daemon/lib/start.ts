import type { StartDecideInput, StartRefusalCode } from '@ferretry/core-ferrets/contract';
import type { LoginsApi } from '@ferretry/plugin-logins/contract';
import type { PlanAnswer } from '../harness.ts';

const NO_LOGIN =
  'The Ferretry harness needs an API key, a proxy or an endpoint login: choose one for it (a Claude or ChatGPT sign-in cannot be used)';

/** One plain sentence (and the closed code, when there is one) for a start this harness cannot serve, or `undefined` to allow it. */
export async function ferretryStartRefusal(
  input: Pick<StartDecideInput, 'harness' | 'login' | 'fast' | 'model' | 'by'>,
  logins: Pick<LoginsApi, 'launchRefusal'> | undefined,
  plan: (login: string) => Promise<PlanAnswer>,
): Promise<{ readonly reason: string; readonly code?: StartRefusalCode } | undefined> {
  if (input.login === undefined || logins === undefined) return { reason: NO_LOGIN };
  const reason = await logins.launchRefusal(input.login, input.harness);
  if (reason !== undefined) return { reason };
  const answer = await plan(input.login);
  if (!answer.ok) return { reason: answer.reason };
  if (input.fast === true)
    return { reason: 'The Ferretry harness does not offer Ferretry fast mode', code: 'unservable_model' };
  // Without a name the agent would ask the company for no model at all. A resume carries none here: its ferret's own record does.
  if (input.model === undefined && answer.plan.defaultModel === undefined && input.by !== 'resume')
    return {
      reason: `No model is known for login ${input.login}. Pick a model, then start again`,
      code: 'unservable_model',
    };
  return undefined;
}
