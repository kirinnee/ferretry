/**
 * WHEN A RUNNING FERRET NEEDS A RESTART (docs/launch-settings.md, "Restart only when it is needed"). Owner: "what's the
 * restart for? restart should only be if we truly need to, like the underlying harness upgrade".
 *
 * A launch records what the CLI RAN ON ({@link LaunchBasis}: the harness version and the runtime, login and model it was
 * started with). A ferret is OUTDATED only while the machine now differs from that in a way a restart alone applies:
 *
 *   - the harness it runs was upgraded (the CLI is the old binary until it is relaunched), or
 *   - the key of its login was changed (the CLI holds the one it was started with, `changed-key.ts`), or
 *   - a launch setting the PERSON changed: its runtime, login or model, or the settings, hooks and permission mode of the
 *     harness's own launch (the harness names those; `fixed-layer`, Ferretry's own tools and words, is not one of them).
 *
 * The words of Ferretry's own instructions are not an input here, so a Ferretry build rewording its prompt can never mark a
 * ferret. (The always-on sections still reach a running ferret live, by the instructions-updated note.)
 *
 * FAIL SAFE: a ferret with no record, or a fact either side could not read, is never marked: a restart is advice taken on
 * proof, never on a guess. Pure.
 */
import type { HarnessLaunchSection } from '../../../contract/kinds/harness.ts';
import type { OutdatedReason } from '../../../contract/index.ts';

/** What a launch ran on. A fact that could not be read is absent, and an absent fact is never compared. */
export interface LaunchBasis {
  readonly harnessVersion?: string;
  readonly runtime?: string;
  readonly login?: string;
  readonly model?: string;
}

const SECTION_WORDS: Readonly<Record<HarnessLaunchSection, string>> = {
  'permission-mode': 'permission mode',
  'fixed-layer': 'fixed layer',
  settings: 'settings',
  hooks: 'hooks',
};

/** Whether a drifted section is the person's to change. The fixed layer is Ferretry's own and never marks a ferret. */
const isPersons = (section: HarnessLaunchSection): boolean => section !== 'fixed-layer';

/**
 * The reasons a restart is truly needed, in the order they are read (harness, runtime, login, model, settings); empty when
 * there is none. `drifted` is the harness's own answer about its launch settings; `harness` names it in words; `keyChanged` says
 * that a key of its login was written again since.
 */
export function outdatedReasons(
  launched: LaunchBasis | undefined,
  now: LaunchBasis,
  drifted: readonly HarnessLaunchSection[],
  names: { readonly harness: string },
  keyChanged = false,
): readonly OutdatedReason[] {
  if (launched === undefined) return [];
  const reasons: OutdatedReason[] = [];
  const { harnessVersion: was, runtime, login, model } = launched;
  if (was !== undefined && now.harnessVersion !== undefined && was !== now.harnessVersion)
    reasons.push({ kind: 'harness', words: `${names.harness} was upgraded (${was} → ${now.harnessVersion})` });
  if (runtime !== undefined && now.runtime !== undefined && runtime !== now.runtime)
    reasons.push({ kind: 'runtime', words: `runtime changed to ${now.runtime}` });
  if (login !== undefined && now.login !== undefined && login !== now.login)
    reasons.push({ kind: 'login', words: `login changed to ${now.login}` });
  if (keyChanged && now.login !== undefined) reasons.push({ kind: 'login', words: `the key of ${now.login} changed` });
  if (model !== undefined && now.model !== undefined && model !== now.model)
    reasons.push({ kind: 'model', words: `model changed to ${now.model}` });
  const settings = drifted.filter(isPersons);
  if (settings.length > 0)
    reasons.push({
      kind: 'settings',
      words: `launch settings changed (${settings.map(section => SECTION_WORDS[section]).join(', ')})`,
    });
  return reasons;
}
