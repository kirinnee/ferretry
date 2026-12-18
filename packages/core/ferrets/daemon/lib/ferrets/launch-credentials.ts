import { err, ok, type Result } from '@ferretry/std';
import type { FerretRecord, LaunchSpec, MachineCredentialAnswer } from '../../../contract/index.ts';
import type { FerretsPorts } from './service.ts';

/** Every launch asks Logins again; credentials stay opaque and are handed only to the harness. */
export async function launchCredentials(
  record: Pick<FerretRecord, 'login' | 'harness'>,
  ports: Pick<FerretsPorts, 'harness' | 'loginCredential' | 'machineCredential'>,
): Promise<Result<Pick<LaunchSpec, 'credential' | 'credentialFiles'>, string>> {
  const machine = record.login === undefined && ports.harness(record.harness)?.runtime?.signIn === 'machine';
  if (record.login === undefined && !machine) return ok({});
  const unavailable =
    record.login === undefined
      ? `the machine sign-in for ${record.harness} could not be checked, so the ferret was not started`
      : `the login ${record.login} could not be checked, so the ferret was not started`;
  let answer: MachineCredentialAnswer;
  try {
    if (record.login === undefined) {
      if (ports.machineCredential === undefined) return err(unavailable);
      answer = await ports.machineCredential(record.harness);
    } else {
      if (ports.loginCredential === undefined) return ok({});
      answer = await ports.loginCredential(record.login, record.harness);
    }
  } catch {
    return err(unavailable);
  }
  if (answer.kind === 'unavailable') return err(answer.sentence);
  if (answer.kind === 'none') return ok({});
  return ok({
    credential: answer.credential,
    ...(answer.files === undefined ? {} : { credentialFiles: answer.files }),
  });
}
