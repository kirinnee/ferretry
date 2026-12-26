/**
 * THE SMALL WORDS A RUNTIME'S SCREENS SHARE: a harness as a person says it, a profile, a model, a sign-in that is the person's own terminal
 * one. The name of a RUNTIME and of its LOGIN is `runtime-words.ts`, the one set: nothing here composes a name from the tool and the way
 * of signing in, and `scripts/validate/no-composed-runtime-names.ts` fails when something does.
 *
 * Pure: no filesystem, no clock.
 */
import type { HarnessKey } from '@ferretry/core-ferrets/contract';
import { harnessWords } from './harness-words.ts';
import type { CredentialStore } from './wire/shared.ts';

// The words come from the one table of harness words (`./harness-words.ts`), read by lookup so a harness that table does not know still
// has a name (its own key) and no branch here names a harness.

/** A harness as a person says it: "Claude", "Codex". */
export const harnessWord = (harness: HarnessKey): string => harnessWords(harness)?.short ?? harness;

/** The word a machine-made runtime name starts with: the CLI's short name, not the wire harness key. */
const cliWordOf = (harness: HarnessKey): string => harnessWords(harness)?.commandWord ?? harness;

/** What the words read of a runtime: the fields `GET /v1/runtimes` already carries (an import's plan carries the same). */
export interface NamedRuntime {
  /** The stored name (what `--agent` takes). */
  readonly name: string;
  readonly harness: HarnessKey;
  readonly harnessDisplayName?: string;
  /** Set when the owner typed the name: it is shown as typed. Absent: the name's own shape decides. */
  readonly namedByOwner?: true;
  /** The name the owner gave the runtime (its file's `label`): shown first. The LOGIN's label is `credential.label`, a different thing. */
  readonly label?: string | undefined;
  readonly credential: {
    readonly id: string;
    readonly store: CredentialStore;
    /** The owner's own label for the login. */
    readonly label?: string | undefined;
  };
  /** The login's provider, when it reads a model catalog (`models.catalog.label`). */
  readonly models?: { readonly catalog: { readonly label: string } } | undefined;
}

/** Whether a stored name is one the machine made: not typed by the owner, and its login's id or its own CLI word with plain suffixes. */
export const isMachineMadeRuntimeName = (
  source: Pick<NamedRuntime, 'name' | 'harness' | 'credential' | 'namedByOwner' | 'label'>,
): boolean =>
  source.label === undefined &&
  source.namedByOwner !== true &&
  (source.name === source.credential.id ||
    new RegExp(`^${cliWordOf(source.harness)}(-[a-z0-9]+)*$`, 'u').test(source.name));

/**
 * A profile in words. The built-ins carry a plumbing name (`ferretry-codex`, `ferretry-claude-pinned-opus-4`) and so do the
 * two an import makes per tool (`claude-default`, `codex-starter`); a profile the owner made is shown as they named it.
 */
export const profileDisplayName = (name: string): string => {
  const imported = /^(claude|codex)-(default|starter)(?:-(\d+))?$/u.exec(name);
  if (imported?.[1] !== undefined && imported[2] !== undefined) {
    const tool = imported[1] === 'codex' ? 'Codex' : 'Claude';
    const words = imported[2] === 'default' ? `Your ${tool} setup` : `${tool} starter`;
    return imported[3] === undefined ? words : `${words} (${imported[3]})`;
  }
  const standard = /^ferretry-(claude-code|claude|codex)$/u.exec(name);
  if (standard?.[1] !== undefined) return `Ferretry standard for ${standard[1] === 'codex' ? 'Codex' : 'Claude'}`;
  const pinned = /^ferretry-(claude-code|claude|codex)-pinned-(.+?)(-own)?$/u.exec(name);
  return pinned?.[1] === undefined || pinned[2] === undefined
    ? name
    : `Ferretry standard for ${pinned[1] === 'codex' ? 'Codex' : 'Claude'}, pinned to ${pinned[2]}${pinned[3] === undefined ? '' : " (this machine's own)"}`;
};

/**
 * A model as a person says it: the label its login's model catalog gives that id (`Opus 5.5`), else the id itself (a model
 * the catalog does not list, a custom id). `choices` is the runtime's own catalog choices, when it reads one.
 */
export const modelDisplayName = (
  id: string,
  choices: readonly { readonly id: string; readonly label?: string | undefined }[] = [],
): string => choices.find(choice => choice.id === id)?.label ?? id;

/**
 * What a login in the `ready` state says when the sign-in is the person's own terminal one (`store: host`): Ferretry cannot see
 * that sign-in, so it never calls it "ready", and uses the words onboarding uses (sentence case; a surface that shows it lowercase lowercases it). `undefined` when "ready" is true as it stands.
 */
export const terminalSignInWords = (store: CredentialStore, word: string): string | undefined =>
  store === 'host' && word === 'ready' ? 'Uses the sign-in on this machine' : undefined;

/** The tool a runtime runs its ferrets in, as a person says it: "Claude Code", "OpenCode". */
export const runtimeToolName = (source: Pick<NamedRuntime, 'harness' | 'harnessDisplayName'>): string =>
  source.harnessDisplayName ?? harnessWords(source.harness)?.name ?? source.harness;

/** The tools' own ids said as a person says them, for a login with no list of names: "opus[1m]", "claude-opus-5-5", "gpt-6-sol". */
const FAMILY = /^(?:claude-)?(opus|sonnet|haiku|fable)((?:-\d{1,2}){0,2})(\[1m\])?$/u;
const capital = (word: string): string => `${word.charAt(0).toUpperCase()}${word.slice(1)}`;

/** A model in words: the name its login's list gives it, else the words its own id is made of; an id of any other shape stays. */
export const modelWords = (
  id: string,
  choices: readonly { readonly id: string; readonly label?: string | undefined }[] = [],
): string => {
  const label = modelDisplayName(id, choices);
  if (label !== id) return label;
  const claude = FAMILY.exec(id);
  if (claude?.[1] !== undefined) {
    const version = (claude[2] ?? '').slice(1).replace('-', '.');
    return `${capital(claude[1])}${version === '' ? '' : ` ${version}`}${claude[3] === undefined ? '' : ' (1M context)'}`;
  }
  const gpt = /^gpt-([\d.]+)((?:-[a-z]+)*)$/u.exec(id);
  return gpt?.[1] === undefined
    ? id
    : [
        `GPT-${gpt[1]}`,
        ...(gpt[2] ?? '')
          .split('-')
          .filter(word => word !== '')
          .map(capital),
      ].join(' ');
};
