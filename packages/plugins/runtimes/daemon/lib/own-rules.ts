/**
 * FERRETRY'S OWN RULES, as launch parts: the words every ferret is told about Ferretry's tools, its settings files, the browser,
 * hypermedia, Pack mode and (for a helper) how it reports to its lead.
 *
 * Until now these words stood only in a runtime's wrapper file (`./account/fixed-layer.ts`, `./wrappers.ts`), and a 5.0 launch
 * starts the harness program directly, so no ferret was ever told them. Here they are `instruction` launch parts, written into
 * every harness home like any plugin's rule (docs/launch-settings.md, "Ferretry's own rules"). The WORDS stay where they were:
 * the wrapper and this source read the same constants, so a rule is changed in one place and said once.
 *
 * Which sections a ferret gets is decided from the switches the OTHER sources set for this launch (`FY_PACK`, `FY_HYPERMEDIA`,
 * `FY_BROWSER_STEALTH`, `FY_PACK_ROUTING`: `env` parts) and from the record's own role and parent, so this source answers in its
 * `after` step, once all the others have. An absent switch is off, as it always was for the wrapper.
 *
 * AGENDA MODE IS NOT HERE. Its old text (`AGENDA_INSTRUCTION`) teaches verbs and an item shape 5.0 does not have; what still holds
 * is said by Asks' own instruction files (asks.md, notify.md), which every ferret that may raise an ask is given.
 */
import type { LaunchPart, LaunchPartSource } from '@ferretry/core-ferrets/contract';
import {
  ALWAYS_ON_SECTIONS,
  BROWSER_INSTRUCTION,
  BROWSER_STEALTH_ENV,
  FERRET_SECTIONS,
  PACK_ROUTING_ENV,
} from './account/fixed-layer.ts';
import { HYPERMEDIA_ENV, PACK_ENV } from './account/pane-contract.ts';

/** The per-ferret sections whose old words are NOT said at launch (see the header): named, so a new section cannot be forgotten. */
export const NOT_SAID_AT_LAUNCH: readonly string[] = ['agenda'];

/** The id of a section's part, as the launch record names it (names and sizes only, never the words). */
export const ownRuleId = (section: string): string => `ferretry-${section}`;
export const BROWSER_RULE_ID = ownRuleId('browser');

/** The `env` parts of a launch, folded in order (a later part's value wins, as it does in the pane's environment). */
const switchesOf = (answered: readonly LaunchPart[]): Readonly<Record<string, string>> =>
  Object.assign({}, ...answered.flatMap(part => (part.kind === 'env' ? [part.env] : [])));

type Spec = Parameters<LaunchPartSource['parts']>[0];

/**
 * @param fy the client binary's name (`kernel.identity.binaries.client`), as the rules name it in their commands.
 */
export function ownRuleParts(fy: string): LaunchPartSource {
  const part = (id: string, text: string): LaunchPart => ({ kind: 'instruction', id, text });
  return {
    parts: async () => [],
    after: async (spec: Spec, answered: readonly LaunchPart[]): Promise<readonly LaunchPart[]> => {
      const env = switchesOf(answered);
      const helper = spec.role === 'helper' || spec.parent !== undefined;
      // A switch nobody set is off; hypermedia alone has the launch's own default: on for an interactive ferret.
      const on = (name: string): boolean =>
        (env[name] ?? (name === HYPERMEDIA_ENV && spec.mode === 'interactive' ? '1' : '0')) === '1';
      // The routing line is a person-editable prompt: quotes, backslashes and control characters are dropped, as the wrapper does.
      const routing = [...(env[PACK_ROUTING_ENV] ?? '')]
        .filter(char => char !== '"' && char !== '\\' && char.charCodeAt(0) > 31 && char.charCodeAt(0) !== 127)
        .join('');
      return [
        ...ALWAYS_ON_SECTIONS(fy, helper).map(section => part(ownRuleId(section.id), section.text)),
        // Always said; only its words follow the stealth switch (anything but `1` says the `off` ones).
        part(BROWSER_RULE_ID, env[BROWSER_STEALTH_ENV] === '1' ? BROWSER_INSTRUCTION.on : BROWSER_INSTRUCTION.off),
        ...FERRET_SECTIONS(fy)
          .filter(section => !NOT_SAID_AT_LAUNCH.includes(section.id) && on(section.env))
          .map(section =>
            part(
              ownRuleId(section.id),
              section.env === PACK_ENV && routing !== '' ? `${section.text}\n${routing}` : section.text,
            ),
          ),
      ];
    },
  };
}
