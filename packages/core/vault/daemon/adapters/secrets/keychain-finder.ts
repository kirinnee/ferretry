import type { BoundProgram, PathsPort, SpawnPort } from '@ferretry/kernel/contract';
import { seconds } from '@ferretry/std';
import type { KeychainLookup, KeyCommand, VaultKeySource } from '../../lib/secrets/key-source.ts';
import { MacosKeychainKeySource } from './macos-keychain-key-source.ts';
import { SecretServiceKeySource } from './secret-service-key-source.ts';

const MACOS_PROGRAMS = ['/usr/bin/security'] as const;
const LINUX_PROGRAMS = ['/usr/bin/gjs', '/run/current-system/sw/bin/gjs', '/usr/local/bin/gjs'] as const;
const ENV_PROGRAMS = ['/usr/bin/printenv', '/run/current-system/sw/bin/printenv'] as const;
const ASK_TIMEOUT = seconds(10);
export const NO_KEYCHAIN_FOR_MS = 5 * 60_000;

const bound = async (
  paths: Pick<PathsPort, 'bindProgram'>,
  candidates: readonly string[],
): Promise<BoundProgram | undefined> => {
  for (const candidate of candidates) {
    const found = await paths.bindProgram(candidate);
    if (found !== undefined) return found;
  }
  return undefined;
};

/** A failed lookup is unavailable, NEVER absence. Only confirmed absence is negatively cached. */
export function keychainFinder(deps: {
  readonly paths: Pick<PathsPort, 'bindProgram'>;
  readonly spawn: Pick<SpawnPort, 'run'>;
  readonly daemonId: string;
  readonly now: () => number;
}): () => Promise<KeychainLookup> {
  let kept: KeychainLookup | undefined;
  let askAgainAt = 0;
  let asking: Promise<KeychainLookup> | undefined;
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
  const look = async (): Promise<KeychainLookup> => {
    try {
      const mac = await bound(deps.paths, MACOS_PROGRAMS);
      let source: VaultKeySource;
      if (mac !== undefined) {
        source = new MacosKeychainKeySource(mac.program, deps.daemonId, commandOver(mac));
        await source.read();
      } else {
        const linux = await bound(deps.paths, LINUX_PROGRAMS);
        if (linux === undefined) {
          const probe = await bound(deps.paths, ENV_PROGRAMS);
          if (probe === undefined)
            return {
              kind: 'unavailable',
              sentence: "can't open: the session bus could not be checked. Nothing was changed",
            };
          const env = await commandOver(probe)(
            probe.program,
            ['DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR'],
            undefined,
          );
          if (env.stderr !== '' || (env.exitCode !== 0 && env.exitCode !== 1)) throw new Error('bus probe refused');
          return env.stdout.trim() === ''
            ? { kind: 'absent', reason: 'no session bus in the daemon environment' }
            : { kind: 'absent', reason: 'install gjs to use the Secret Service' };
        }
        const secretService = new SecretServiceKeySource(linux.program, deps.daemonId, commandOver(linux));
        if (!(await secretService.available()))
          return { kind: 'absent', reason: 'no Secret Service on this session bus' };
        source = secretService;
      }
      return { kind: 'usable', source };
    } catch {
      return {
        kind: 'unavailable',
        sentence:
          "can't open: the system keychain is locked, unreachable, changed, or did not answer. Nothing was changed",
      };
    }
  };
  return async () => {
    if (kept?.kind === 'usable' || (kept?.kind === 'absent' && deps.now() < askAgainAt)) return kept;
    asking ??= look().finally(() => {
      asking = undefined;
    });
    const result = await asking;
    if (result.kind !== 'unavailable') {
      kept = result;
      askAgainAt = deps.now() + NO_KEYCHAIN_FOR_MS;
    }
    return result;
  };
}
