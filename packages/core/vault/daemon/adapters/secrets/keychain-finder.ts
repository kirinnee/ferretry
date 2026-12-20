import type { BoundProgram, PathsPort, SpawnPort } from '@ferretry/kernel/contract';
import { seconds } from '@ferretry/std';
import type { KeyCommand, VaultKeySource } from '../../lib/secrets/key-source.ts';
import { MacosKeychainKeySource } from './macos-keychain-key-source.ts';
import { SecretServiceKeySource } from './secret-service-key-source.ts';

/** The only places a keychain program is looked for, by ABSOLUTE path: never the inherited `PATH`, never a name. */
const MACOS_PROGRAMS = ['/usr/bin/security'] as const;
const LINUX_PROGRAMS = [
  '/usr/bin/secret-tool',
  '/run/current-system/sw/bin/secret-tool',
  '/usr/local/bin/secret-tool',
  '/opt/homebrew/bin/secret-tool',
] as const;

/** A locked keyring can raise a prompt and wait for ever; no answer inside this is "did not answer". */
const ASK_TIMEOUT = seconds(10);
/** How long "no keychain here" is believed before the machine is asked again (a keyring unlocked since). */
export const NO_KEYCHAIN_FOR_MS = 5 * 60_000;

/** The kernel proved this file: root-owned, not writable by this account, named as asked. A program that fails it is no keychain. */
const bound = async (
  paths: Pick<PathsPort, 'bindProgram'>,
  candidates: readonly string[],
): Promise<BoundProgram | undefined> => {
  for (const candidate of candidates) {
    const found = await paths.bindProgram(candidate).catch(() => undefined);
    if (found !== undefined) return found;
  }
  return undefined;
};

/**
 * The one keychain adapter this machine has, or `undefined`, so the key stays in its file.
 *
 * A candidate is used only when the kernel binds it ({@link PathsPort.bindProgram}) and it is proved again before EVERY
 * run (`verify`), and only once the keychain has ANSWERED a look for the item (found or not): a Linux box with
 * `secret-tool` and no session bus, or a locked macOS keychain, is "no keychain" for now and the file keeps the key. The
 * secret goes to the child on stdin only. A positive answer is kept; a negative one is believed for five minutes.
 */
export function keychainFinder(deps: {
  readonly paths: Pick<PathsPort, 'bindProgram'>;
  readonly spawn: Pick<SpawnPort, 'run'>;
  readonly daemonId: string;
  readonly now: () => number;
}): () => Promise<VaultKeySource | undefined> {
  let found: VaultKeySource | undefined;
  let askAgainAt = 0;
  let asking: Promise<VaultKeySource | undefined> | undefined;

  const commandOver =
    (program: BoundProgram): KeyCommand =>
    async (_name, args, stdin) => {
      if (!(await program.verify())) throw new Error('the program changed since it was proved');
      const result = await deps.spawn.run(program.program, args, {
        ...(stdin === undefined ? {} : { stdin }),
        timeout: ASK_TIMEOUT,
        maxBytes: 4096,
      });
      return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr };
    };

  const look = async (): Promise<VaultKeySource | undefined> => {
    const mac = await bound(deps.paths, MACOS_PROGRAMS);
    const linux = mac === undefined ? await bound(deps.paths, LINUX_PROGRAMS) : undefined;
    const source: VaultKeySource | undefined =
      mac !== undefined
        ? new MacosKeychainKeySource(mac.program, deps.daemonId, commandOver(mac))
        : linux !== undefined
          ? new SecretServiceKeySource(linux.program, deps.daemonId, commandOver(linux))
          : undefined;
    if (source === undefined) return undefined;
    try {
      await source.read();
      return source;
    } catch {
      return undefined;
    }
  };

  return async () => {
    if (found !== undefined) return found;
    if (deps.now() < askAgainAt) return undefined;
    asking ??= look().finally(() => {
      asking = undefined;
    });
    const answer = await asking;
    if (answer === undefined) askAgainAt = deps.now() + NO_KEYCHAIN_FOR_MS;
    else found = answer;
    return answer;
  };
}
