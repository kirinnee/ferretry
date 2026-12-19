import type { StartDecideInput, StartRefusalCode } from '@ferretry/core-ferrets/contract';
import type { LoginsApi } from '@ferretry/plugin-logins/contract';

/** What dsh answers when it has no DeepSeek API key to run on (its own error is `MISSING_CREDENTIAL`). */
const DSH_NO_LOGIN =
  'dsh needs a DeepSeek API key: choose a DeepSeek API-key login for it (without one dsh stops with MISSING_CREDENTIAL)';

/** One plain sentence (and the closed code, when there is one) for a start dsh cannot serve, or `undefined` to allow it. */
export async function dshStartRefusal(
  input: Pick<StartDecideInput, 'harness' | 'login' | 'fast'>,
  logins: Pick<LoginsApi, 'launchRefusal'> | undefined,
): Promise<{ readonly reason: string; readonly code?: StartRefusalCode } | undefined> {
  if (input.login === undefined || logins === undefined) return { reason: DSH_NO_LOGIN };
  const reason = await logins.launchRefusal(input.login, input.harness);
  if (reason !== undefined) return { reason };
  if (input.fast === true) return { reason: 'dsh does not offer Ferretry fast mode', code: 'unservable_model' };
  return undefined;
}
