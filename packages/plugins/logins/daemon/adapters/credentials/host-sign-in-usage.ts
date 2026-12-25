/**
 * WHAT IS LEFT on the person's OWN sign-in (`store: host`), read with that sign-in's own token: the owner allowed exactly
 * this one use of it: for a person's add, sign-in and Check now ("Yes, only for that"), and, on 2026-12-25 at 9:16 AM PST, for the Warden's move
 * ("May the Warden read how much is left on your terminal's sign-in, when a ferret needs another login?": Yes; asked about the Claude
 * Code in the terminal, so Codex's own file is never read for a move). One bodyless GET to the login's own company, and nothing else: never a prompt,
 * never a refresh, never a write to the person's file, and never on a timer, a list read or a start. The moments it
 * happens are the callers' (`CredentialStatusService.readHostUsage`): a person's Check now, a finished sign-in, a login
 * file that appears (at most once in 10 minutes for each tool, because a ferret can write a file too), and the Warden's move (just
 * before it moves a ferret between two marked logins, at most once a minute for each tool).
 *
 * The text of the file and the token exist inside {@link readHostSignInUsage}, for one read. Only percentages, reset times
 * and the instant come back: no digest of the material, no provider body, no caught message.
 *
 * It runs here and not on the housekeeping worker, because that thread's protocol has, on purpose, no field a sign-in could
 * travel in (S176), and its grants name Ferretry's own store only.
 *
 * GAP: a home moved with `CLAUDE_CONFIG_DIR` or `CODEX_HOME` is not reachable (a plugin cannot read the person's shell
 * variables), and on a Mac Claude keeps its sign-in in the keychain, which is never opened: both read as nothing.
 */
import { join } from 'node:path';
import type { RootsPort } from '@ferretry/kernel/contract';
import { byHarness, type HarnessKind } from '../../lib/shared/harness.ts';
import {
  activeUsageReading,
  type CredentialUsageReading,
  localCredentialFacts,
  type LocalCredentialFacts,
  localReadingAt,
} from '../../lib/credentials/credential-status.ts';
import type { AnthropicUsageProbe } from './anthropic-usage-probe.ts';
import type { CodexUsageProbe } from './codex-usage-probe.ts';
import { MAX_SIGN_IN_FILE_BYTES } from './host-claude-file.ts';
import { activeUsageRead } from './material-read.ts';

export interface HostSignInUsagePorts {
  readonly roots: Pick<RootsPort, 'harnessFile'>;
  readonly userHome: () => string;
  readonly now: () => number;
  readonly anthropic: Pick<AnthropicUsageProbe, 'probeMaterial'>;
  readonly codex: Pick<CodexUsageProbe, 'probeMaterial'>;
}

/** Each harness's own file under the person's home: the two paths the kernel pins, and no other. */
const fileOf = (home: string, harness: HarnessKind): string =>
  byHarness(harness, {
    claude: () => join(home, '.claude', '.credentials.json'),
    codex: () => join(home, '.codex', 'auth.json'),
  });

/** Whether the file holds an access token that is still good now: an expired one sends no request, and is never renewed here. */
const current = (harness: HarnessKind, facts: LocalCredentialFacts, now: number): boolean =>
  byHarness(harness, {
    claude: () => localReadingAt(facts, now).state === 'valid',
    codex: () =>
      facts.codex?.state === 'tokens' &&
      facts.codex.hasAccess &&
      (facts.codex.accessExpiresAt === undefined || facts.codex.accessExpiresAt > now),
  });

/** The numbers, or nothing: no file, one that cannot be read, an expired sign-in or a company that did not answer. */
export async function readHostSignInUsage(
  ports: HostSignInUsagePorts,
  harness: HarnessKind,
): Promise<CredentialUsageReading | undefined> {
  try {
    const file = ports.roots.harnessFile(fileOf(ports.userHome(), harness));
    const stat = await file.stat();
    if (stat === undefined || stat.size > MAX_SIGN_IN_FILE_BYTES) return undefined;
    const blob = (await file.readText(MAX_SIGN_IN_FILE_BYTES)).trim();
    const material = { outcome: 'found' as const, blob };
    if (!current(harness, localCredentialFacts(harness, material, undefined), ports.now())) return undefined;
    const { result } = await activeUsageRead(harness, material, ports);
    return activeUsageReading(
      byHarness(harness, { claude: () => 'anthropic-usage' as const, codex: () => 'codex-usage' as const }),
      result,
      ports.now(),
    );
  } catch {
    return undefined;
  }
}
