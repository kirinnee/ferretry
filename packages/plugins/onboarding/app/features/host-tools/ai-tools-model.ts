/**
 * THE "AI TOOLS" SECTION OF SETTINGS › COMPUTER TOOLS AS DATA (pure: no React, no storage, no clock, no network).
 *
 * It answers one question: which of the AI tools (Claude Code, Codex and the others the registry lists) are missing on this computer.
 * The list and the facts are the registry's, read as the "Which AI tools" page reads them (`agents-model.ts`: its order, its
 * install fact, its "not looked at yet"); nothing here names a tool.
 *
 *   - The built-in Ferretry agents (free, strict) are LEFT OUT: nothing to install, nothing to check.
 *   - A tool the registry says is here is here. A tool it says is missing is missing, UNLESS the install card for it said HERE a
 *     moment ago (`card[key] === true`): the registry's answer is the older one, so the row says Installed. The card saying
 *     missing never overrules a registry that says here, and a card that did not know (`undefined`) says nothing at all.
 *   - A tool the registry could not look at is never "missing": the row says so and the card's own words follow.
 */
import { type Harness, isBuiltin, isInstalled, isUnchecked, listedHarnesses } from '../agents/agents-model.ts';

export type AiState = 'here' | 'missing' | 'unchecked' | 'installing';

export interface AiRow {
  readonly key: string;
  readonly label: string;
  readonly state: AiState;
  /** The version the registry saw, when the tool is here by its word. */
  readonly version?: string;
  /** What the registry itself says about a tool that is not here: shown only when it names no place on disk. */
  readonly reason?: string;
}

/** What the install card of each tool said last: `true` here, `false` missing, absent when it did not know. */
export type CardSays = Readonly<Record<string, boolean | undefined>>;

/** A sentence that names a place on disk (`/home/…`, `~/…`, `C:\…`) is never shown to a person here. */
const namesAPath = (words: string): boolean => /(^|[\s"'(=])~?\/[\w.-]|\b[A-Za-z]:\\/u.test(words);

/** The rows of the section, in the one tool order, built-in agents left out. Empty: there is no section. */
export function aiRowsOf(
  harnesses: readonly Harness[],
  card: CardSays,
  working: Readonly<Record<string, boolean>> = {},
): readonly AiRow[] {
  return listedHarnesses(harnesses.filter(harness => !isBuiltin(harness))).map((harness): AiRow => {
    const fact = harness.install;
    if (isInstalled(harness) && fact?.found === true)
      return { key: harness.key, label: harness.label, state: 'here', version: fact.version };
    if (card[harness.key] === true) return { key: harness.key, label: harness.label, state: 'here' };
    // The card's install is running (or it is looking again after a good one): the row says so, even while its own look is unfinished.
    // After a failure the card says it is not, and the row is "missing" again.
    if (working[harness.key] === true) return { key: harness.key, label: harness.label, state: 'installing' };
    if (isUnchecked(harness)) return { key: harness.key, label: harness.label, state: 'unchecked' };
    const reason = fact?.found === false && !namesAPath(fact.reason) ? fact.reason : undefined;
    return { key: harness.key, label: harness.label, state: 'missing', ...(reason === undefined ? {} : { reason }) };
  });
}

/** Whether any row still waits for the registry's first word about it (the section asks again shortly). */
export const anyUnchecked = (rows: readonly AiRow[]): boolean => rows.some(row => row.state === 'unchecked');
