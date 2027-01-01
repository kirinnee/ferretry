/**
 * The one fact of each harness that decides how Git's settings are handed over. Each harness's own unit tests pin what it really says
 * (`facts.test.ts` of Claude Code and Codex, `harness.test.ts` of dsh): a plugin does not reach into another one.
 */
import type { HarnessFacts, HarnessKey } from '@ferretry/core-ferrets/contract';

type Fact = Pick<HarnessFacts, 'sandboxKeepsNumberedGitSettingsOnly'>;
const FACTS: Readonly<Record<string, Fact>> = {
  'claude-code': { sandboxKeepsNumberedGitSettingsOnly: true },
  codex: {},
  dsh: {},
};

export const shippedHarnessFacts = (harness: HarnessKey): Fact | undefined => FACTS[harness];
