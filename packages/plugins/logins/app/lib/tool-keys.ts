/**
 * Keys-only add-a-login for a tool that is neither Claude Code nor Codex (the built-in Ferretry harness, `keys:ferretry-free`).
 *
 * The tool says which login kinds it can spend (`tools[].accepts`, from the harness's own `accepts` list, read by the daemon
 * through `harnessInstall`). This panel offers only the three key kinds (an API key, a proxy, an endpoint) of those, and never a
 * subscription sign-in: a tool that accepts none of the three is offered nothing. A login made here is an ordinary
 * environment login made from a preset and carries every half the preset offers, so the tool reads the provider variables
 * it needs; only a preset that one of the two CLIs can be written for is listed (a Copilot or Kiro key is those tools' own).
 */
import type { LoginKindKey } from '@ferretry/core-ferrets/contract';
import type { ProviderPresetCatalog, ProviderPresetView } from '../../contract/index.ts';
import { isSupportedHarnessKey } from '../../contract/harness-words.ts';
import { makersOfferedFor } from '../../contract/offered-for.ts';

/** The login kinds that are a key, not a sign-in. */
const KEY_KINDS: readonly LoginKindKey[] = ['api-key', 'proxy', 'endpoint'];

/** A harness key's shape (kebab-case, at most 40): the same test a harness key passes on the wire. */
const TOOL_KEY = /^[a-z0-9][a-z0-9-]{0,39}$/u;

/** The tool a `keys:<key>` subject names when it is not one of the two CLIs; `undefined` for a malformed key. */
export const toolKeyOfWord = (word: string): string | undefined =>
  TOOL_KEY.test(word) && !isSupportedHarnessKey(word) ? word : undefined;

/** The key kinds tool `key` accepts, as it published them; none when it is not registered or published none. */
export const acceptedKeyKinds = (catalog: ProviderPresetCatalog, key: string): readonly LoginKindKey[] =>
  (catalog.tools?.find(tool => tool.key === key)?.accepts ?? []).filter(kind => KEY_KINDS.includes(kind));

/**
 * The providers tool `key` is offered, by the one rule in `contract/offered-for.ts` (`makersOfferedFor`): a tool with halves
 * of its own (Kiro, Copilot, OpenCode) gets the makers that have one, its own key first; Ferretry's tools, which are nobody's
 * half, get the makers a CLI half can be written for.
 */
export const presetsSpentBy = (catalog: ProviderPresetCatalog, key: string): readonly ProviderPresetView[] =>
  acceptedKeyKinds(catalog, key).length === 0 ? [] : makersOfferedFor(key, catalog.presets);
