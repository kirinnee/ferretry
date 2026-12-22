/**
 * What the edit screen is given for an instructions file holding `text`: the one door a component's text leaves by
 * (`componentCatalog`), which runs `redactText` over it. Shared by the redaction tests (S21 to S26).
 */
import { componentCatalog } from '../../../daemon/lib/service/catalog.ts';
import { parseAccountModel } from '../../../daemon/lib/account/schema.ts';
import { REAL_KITS } from '../../support/real-kits.ts';

const MODEL = parseAccountModel({ version: 1, components: { instructions: { notes: { file: 'notes.md' } } } });

export const HIDDEN = '‹hidden›';

export function shownFor(text: string): { text: string; redacted: boolean } {
  const catalog = componentCatalog(MODEL, {
    format: 'present',
    machineName: 'box',
    tools: { claude: undefined, codex: undefined },
    runningSessions: 0,
    userHome: '/home/person',
    acceptsAutoPermissionMode: true,
    kits: REAL_KITS,
    instructionBodies: { notes: text },
  });
  const content = catalog.kinds[0]?.components[0]?.content;
  if (content?.form !== 'text') throw new Error('expected text content');
  return { text: content.text, redacted: content.redacted };
}

/**
 * `shownFor`, remembering each text it has read. The same text always gives the same answer, and the generated families
 * and the differential rounds hand it the same text again (a structured round is read by two tests, a tightened text by
 * three checks), so the second reading costs nothing. The perf tests keep calling `shownFor`: a remembered answer
 * measures nothing. The memory is dropped past 200,000 texts so a very large family stays small.
 */
const REMEMBERED = new Map<string, { text: string; redacted: boolean }>();
export function shownForOnce(text: string): { text: string; redacted: boolean } {
  const known = REMEMBERED.get(text);
  if (known !== undefined) return { ...known };
  if (REMEMBERED.size >= 200_000) REMEMBERED.clear();
  const shown = shownFor(text);
  REMEMBERED.set(text, shown);
  return { ...shown };
}
