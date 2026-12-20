import type { LaunchSpec, RunSpec } from '@ferretry/core-ferrets/contract';
import { AcpLaunchRegistrationSchema, type AcpLaunchRegistration } from '../../contract/harness-entry.ts';
import { registryAcpCommand } from './harness-command.ts';

/** ACP owns construction; the full private environment is captured with the approval's destination and Vault handle. */
export function launchRegistration(
  spec: Pick<LaunchSpec, 'harness' | 'ferret' | 'home' | 'folder'>,
  resolved: readonly string[],
  env: RunSpec['env'],
): AcpLaunchRegistration {
  const [program, ...args] = registryAcpCommand(spec.home, resolved);
  return AcpLaunchRegistrationSchema.parse({
    harness: spec.harness,
    ferret: spec.ferret,
    program,
    args,
    cwd: spec.folder,
    env,
  });
}

/** Whole-descriptor comparison, repeated after the last await. An equal-looking but different Vault handle is refused. */
export function refusedRegisteredLaunch(
  spec: Pick<RunSpec, 'harness' | 'ferret' | 'command' | 'cwd' | 'env'>,
  registered: AcpLaunchRegistration,
): string | undefined {
  if (spec.harness !== registered.harness || spec.ferret !== registered.ferret)
    return 'the harness or ferret differs from its approved launch descriptor';
  if (
    spec.command[0] !== registered.program ||
    spec.command.length !== registered.args.length + 1 ||
    !registered.args.every((word, index) => word === spec.command[index + 1])
  )
    return 'the agent command differs from its approved launch descriptor';
  if (spec.cwd !== registered.cwd) return 'the agent working folder differs from its approved launch descriptor';
  if (spec.env !== registered.env) return 'the agent environment differs from its approved launch descriptor';
  return undefined;
}
