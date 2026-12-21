import type { BoundProgram, PathsPort, SpawnPort } from '@ferretry/kernel/contract';
import { seconds } from '@ferretry/std';
import type { KeychainLookup, KeyCommand, VaultKeySource } from '../../lib/secrets/key-source.ts';
import { MacosKeychainKeySource } from './macos-keychain-key-source.ts';
import { SecretServiceKeySource } from './secret-service-key-source.ts';

const MACOS_PROGRAMS = ['/usr/bin/security'] as const;
const LINUX_PROGRAMS = ['/usr/bin/gjs', '/run/current-system/sw/bin/gjs', '/usr/local/bin/gjs'] as const;
const ASK_TIMEOUT = seconds(10);

const bound = async (
  paths: Pick<PathsPort, 'bindProgram'>,
  candidates: readonly string[],
): Promise<BoundProgram | undefined> => {
  for (const candidate of candidates) {
    const found = await paths.bindProgram(candidate, { requireProof: true });
    if (found !== undefined) return found;
  }
  return undefined;
};

/** Only usable sources are cached. Every absence is freshly proved, including after a doctor check. */
export function keychainFinder(deps: {
  readonly paths: Pick<PathsPort, 'bindProgram'>;
  readonly spawn: Pick<SpawnPort, 'run'>;
  readonly daemonId: string;
}): () => Promise<KeychainLookup> {
  let kept: KeychainLookup | undefined;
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
          return { kind: 'absent', reason: 'install gjs to use the Secret Service' };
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
    if (kept?.kind === 'usable') return kept;
    asking ??= look().finally(() => {
      asking = undefined;
    });
    const result = await asking;
    if (result.kind === 'usable') kept = result;
    return result;
  };
}
