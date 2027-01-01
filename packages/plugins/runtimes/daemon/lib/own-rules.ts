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
 * AGENDA MODE IS NOT HERE. Its text for a wrapper (`AGENDA_INSTRUCTION`) says the rule in short; the whole of it
 * is said by the Agenda plugin's own text (agenda.md) or, with that plugin off, by those of Asks (chat.md, notify.md), which every ferret
 * that may raise an ask is given.
 */
import type { LaunchPart, LaunchPartSource } from '@ferretry/core-ferrets/contract';
import {
  ALWAYS_ON_SECTIONS,
  BROWSER_INSTRUCTION,
  BROWSER_STEALTH_ENV,
  FERRET_SECTIONS,
  PACK_ROUTING_ENV,
  SUB_FERRET_ENV,
} from './account/fixed-layer.ts';
import { HYPERMEDIA_ENV, PACK_ENV } from './account/pane-contract.ts';

/** The per-ferret sections whose old words are NOT said at launch (see the header): named, so a new section cannot be forgotten. */
export const NOT_SAID_AT_LAUNCH: readonly string[] = ['agenda'];

/** The id of a section's part, as the launch record names it (names and sizes only, never the words). */
export const ownRuleId = (section: string): string => `ferretry-${section}`;
export const BROWSER_RULE_ID = ownRuleId('browser');

/**
 * The switches a launch carries, as the pane gets them: `env` parts in order, a later value wins. A development shell's `FY_*`
 * names reach no pane (`partEnvironment` in Ferrets), so they decide nothing here either.
 */
const switchesOf = (answered: readonly LaunchPart[]): Readonly<Record<string, string>> =>
  Object.assign({}, ...answered.flatMap(part => (part.kind === 'env' ? [part.env] : [])));

type Spec = Parameters<LaunchPartSource['parts']>[0];
/** What the rules are decided from besides the switches. */
type Who = Pick<Spec, 'role' | 'parent' | 'mode'>;
type Build = (spec: Who, answered: readonly LaunchPart[]) => Promise<readonly LaunchPart[]> | readonly LaunchPart[];

/** The id of the part that says Ferretry's own rules could not be worked out for this launch. */
export const OWN_RULES_MISSING_ID = 'ferretry-rules-missing';
/** The id of the part that says only Pack mode's routing line is missing. */
export const PACK_ROUTING_MISSING_ID = 'ferretry-pack-routing-missing';
/** Set by Packs when it could not work out the routing line; Pack mode itself stays on. */
export const PACK_ROUTING_FAILED_ENV = 'FY_PACK_ROUTING_FAILED';
/** How long the rules may take to work out: they are a plain function of the launch, so this is a safety net, not a wait. */
const OWN_RULES_DEADLINE_MS = 5000;

/** Who to tell: a lead tells the person; a helper never raises an ask or notifies the owner, it tells its lead. */
const whoToTell = (fy: string, helper: boolean): string =>
  helper
    ? `Tell your lead (\`${fy} send <lead-callsign> "<message>"\`), never the owner: do not raise agenda items or notify the owner; report to your lead, and end with \`${fy} signal done "<result>"\`. Your lead presses Restart CLI to try again.`
    : 'Tell the person at your first reply. They press Restart CLI to try again.';

const missingText = (fy: string, helper: boolean): string =>
  [
    "## Ferretry's own rules are missing",
    'Ferretry could not work out its own instructions for this launch, so what it normally tells you about its tools, its settings files, the browser, Pack mode and (for a helper) reporting to your lead did not reach this conversation.',
    whoToTell(fy, helper),
  ].join('\n');

const routingMissingText = (fy: string, helper: boolean): string =>
  [
    "## Pack mode's routing line is missing",
    'Ferretry could not work out which models Pack mode should route work to for this launch. Pack mode itself is on; you have no routing line.',
    `Use \`${fy} recommend\` to see what is usable. ${whoToTell(fy, helper)}`,
  ].join('\n');

export interface OwnRulesDeps {
  /** Where a missing-rules sentence goes (the daemon log). */
  readonly warn: (message: string) => void;
  /** The daemon's clock: runs `fn` after `ms` and returns the way to cancel it. */
  readonly after: (ms: number, fn: () => void) => () => void;
  /** How long the rules may take; the default is {@link OWN_RULES_DEADLINE_MS}. */
  readonly deadlineMs?: number;
  /** The rules themselves. A test replaces it; the launch never does. */
  readonly build?: (fy: string) => Build;
}

/** The parts for a launch, from the other sources' switches and the record's role and parent. */
const buildOwnRules =
  (fy: string): Build =>
  (spec, answered) => {
    const part = (id: string, rule: string, added = ''): LaunchPart => ({
      kind: 'instruction',
      id,
      text: `${rule}${added}`,
      rule,
    });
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
        .filter(
          section =>
            !NOT_SAID_AT_LAUNCH.includes(section.id) &&
            on(section.env) &&
            !(helper && section.unlessEnv === SUB_FERRET_ENV),
        )
        .map(section =>
          part(
            ownRuleId(section.id),
            section.text,
            section.env === PACK_ENV && routing !== '' ? `\n${routing}` : '',
          ),
        ),
      ...(on(PACK_ENV) && env[PACK_ROUTING_FAILED_ENV] === '1'
        ? [part(PACK_ROUTING_MISSING_ID, routingMissingText(fy, helper))]
        : []),
    ];
  };

/**
 * A rule that cannot be worked out never stops the ferret and is never silent: the ferret starts, its home holds a part that says
 * what is missing, and the daemon log says it too.
 *
 * @param fy the client binary's name (`kernel.identity.binaries.client`), as the rules name it in their commands.
 */
export function ownRuleParts(fy: string, deps: OwnRulesDeps): LaunchPartSource {
  const build = (deps.build ?? buildOwnRules)(fy);
  return {
    parts: async () => [],
    // The same rules for a ferret that runs, from the switches its launch recorded (the routing line is none of them, and is no rule).
    rulesNow: async ({ switches, ...who }) =>
      (await build(who, [{ kind: 'env', env: switches }])).flatMap(part =>
        part.kind === 'instruction' ? [{ id: part.id, text: part.rule ?? part.text }] : [],
      ),
    after: async (spec: Spec, answered: readonly LaunchPart[]): Promise<readonly LaunchPart[]> => {
      let cancel: () => void = () => undefined;
      try {
        const late = new Promise<never>((_, reject) => {
          cancel = deps.after(deps.deadlineMs ?? OWN_RULES_DEADLINE_MS, () => reject(new Error('too slow')));
        });
        const parts = await Promise.race([Promise.resolve(build(spec, answered)), late]);
        if (parts.some(part => part.kind === 'instruction' && part.id === PACK_ROUTING_MISSING_ID))
          deps.warn(
            'Pack mode is on for a launch but its routing line could not be worked out: the ferret was told so',
          );
        return parts;
      } catch {
        deps.warn("Ferretry's own rules could not be worked out for a launch: the ferret was told they are missing");
        return [
          {
            kind: 'instruction',
            id: OWN_RULES_MISSING_ID,
            text: missingText(fy, spec.role === 'helper' || spec.parent !== undefined),
          },
        ];
      } finally {
        cancel();
      }
    },
  };
}
