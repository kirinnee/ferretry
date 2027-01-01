/** What the shipped harnesses say about themselves: their own facts, never a copy. */
import type { HarnessFacts, HarnessKey } from '@ferretry/core-ferrets/contract';
import { CLAUDE_CODE_FACTS } from '../../../claude-code/daemon/lib/harness/facts.ts';
import { CODEX_FACTS } from '../../../codex/daemon/lib/facts.ts';
import { DSH_FACTS } from '../../../dsh/daemon/lib/home.ts';

const FACTS: Readonly<Record<string, HarnessFacts>> = {
  'claude-code': CLAUDE_CODE_FACTS,
  codex: CODEX_FACTS,
  dsh: DSH_FACTS,
};

export const shippedHarnessFacts = (harness: HarnessKey): HarnessFacts | undefined => FACTS[harness];
