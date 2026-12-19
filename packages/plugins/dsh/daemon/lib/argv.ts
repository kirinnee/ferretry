import { LaunchRefusal } from '@ferretry/core-ferrets/contract';

/**
 * EVERY way Ferretry runs dsh, as a closed table. dsh has a web UI (`dsh web`: a remote-code-execution surface behind a URL
 * token it prints), a headless mode and an SDK mode; Ferretry uses none of them and never captures any of their output. It speaks to
 * dsh as an ACP agent over stdio, and nothing else:
 *
 * - `acp`: `node <entry> --profile acp`, the only way a ferret's agent is started or resumed;
 * - `version`: `node <entry> --version`, which prints the release and starts nothing.
 *
 * A launch builds its argv from this table only, and `assertDshArgv` refuses a word that could open a listener or another mode.
 */
export const DSH_TAILS = {
  acp: ['--profile', 'acp'],
  version: ['--version'],
} as const;

/** Words and flags that start another dsh mode or open a listener; never in any argv this plugin builds. */
const NEVER =
  /^(?:web|headless|sdk|tui|plugin|--host(?:=.*)?|--port(?:=.*)?|--public-url(?:=.*)?|--trusted-host(?:=.*)?|--tls-.*|--inspect.*|--no-open)$/u;

export function assertDshArgv(argv: readonly string[]): readonly string[] {
  if (argv.some(word => NEVER.test(word)))
    throw new LaunchRefusal('Ferretry runs dsh as an ACP agent only, never as a server');
  return argv;
}

/** `node <entry> --profile acp`. */
export const acpArgv = (node: string, entry: string): readonly string[] =>
  assertDshArgv([node, entry, ...DSH_TAILS.acp]);

/** `<entry> --version`, run by Node. */
export const versionArgv = (entry: string): readonly string[] => assertDshArgv([entry, ...DSH_TAILS.version]);
