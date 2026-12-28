/**
 * THE DEFAULTS STEP AS DATA (B5-19 S10; no React, no calls): which runtimes the dropdown offers and which it greys out with
 * the reason, what the machine's permission choice is called, and where new worktrees go. The section draws these and
 * `read-defaults.ts` fetches what they read; each rule has one owner and one test.
 */
import {
  type RuntimeCatalog,
  type RuntimeView,
  type WordsLogin,
  RuntimeCatalogSchema,
  runtimeWords,
} from '@ferretry/plugin-runtimes/contract';
import { projectGroup } from '@ferretry/core-ferrets/contract';
import { readConfigText } from '@ferretry/std/yaml';

/** The dropdown's value for "no runtime of its own": a ferret started here takes the machine's default. */
export const MACHINE_DEFAULT = '';

export interface RuntimeChoice {
  readonly value: string;
  readonly label: string;
  /** The reason it cannot be picked, in the daemon's words. */
  readonly hint?: string;
  readonly disabled?: boolean;
}

/** The catalog as the daemon answered it; an answer that is not one is no catalog, never a half-read list. */
export const readCatalog = (answer: unknown): RuntimeCatalog | undefined => {
  const parsed = RuntimeCatalogSchema.safeParse(answer);
  return parsed.success ? parsed.data : undefined;
};

/** Whether a start on this runtime would be accepted now (the picker on New ferret offers exactly these). */
const canStart = (runtime: RuntimeView): boolean => runtime.launch.available && runtime.disabled === undefined;

/** Why a runtime cannot start, in the daemon's words (its own switch first, then what the launch says). */
const whyNot = (runtime: RuntimeView): string =>
  runtime.disabled !== undefined
    ? (runtime.disabled.reason ?? 'Switched off')
    : runtime.launch.available
      ? 'Cannot start'
      : runtime.launch.reason;

/**
 * The dropdown's rows: "Machine default (name)" first, then each runtime that can start, then the ones that cannot, greyed
 * with the reason. A saved runtime the catalog no longer has stays in the list, greyed, so the box never claims a choice it
 * is not showing.
 */
export const runtimeChoices = (
  catalog: RuntimeCatalog | undefined,
  machineDefault: string | undefined,
  saved: string,
  logins?: readonly WordsLogin[],
): readonly RuntimeChoice[] => {
  const runtimes = catalog?.runtimes ?? [];
  // The one name of every runtime, worked out over all of them (a runtime that cannot start still takes its number).
  const words = runtimeWords(runtimes, logins);
  const nameOf = (runtime: RuntimeView): string => words.get(runtime.name)?.name ?? runtime.name;
  // The tool beside the name, and whose account when two read alike.
  const tool = (runtime: RuntimeView): string | undefined => {
    const each = words.get(runtime.name);
    return each === undefined ? undefined : [each.harness, each.who].filter(part => part !== undefined).join(' · ');
  };
  const standing = runtimes.find(runtime => runtime.name === machineDefault);
  const first: RuntimeChoice = {
    value: MACHINE_DEFAULT,
    label:
      machineDefault === undefined
        ? 'Machine default'
        : `Machine default (${standing ? nameOf(standing) : machineDefault})`,
  };
  const ready = runtimes
    .filter(canStart)
    .map((runtime): RuntimeChoice => ({ value: runtime.name, label: nameOf(runtime), hint: tool(runtime) }));
  const stuck = runtimes
    .filter(runtime => !canStart(runtime))
    .map(
      (runtime): RuntimeChoice => ({
        value: runtime.name,
        label: nameOf(runtime),
        hint: whyNot(runtime),
        disabled: true,
      }),
    );
  const missing =
    saved !== MACHINE_DEFAULT && !runtimes.some(runtime => runtime.name === saved)
      ? [
          {
            value: saved,
            label: saved,
            hint: 'No longer exists on this machine',
            disabled: true,
          } satisfies RuntimeChoice,
        ]
      : [];
  return [first, ...ready, ...stuck, ...missing];
};

/** The harness config file that holds a harness's permission mode (only the two that have one). */
export const PERMISSION_FILES: Readonly<Record<string, string>> = {
  'claude-code': 'harness-claude-code.yaml',
  codex: 'harness-codex.yaml',
};

export type PermissionMode = 'auto' | 'skip';

/** The mode a harness file says: skip when it says none (the machine's default), `undefined` when it cannot be told safely. */
export const permissionModeOf = (text: string): PermissionMode | undefined => {
  const read = readConfigText(text);
  if (!read.ok) return undefined;
  const { value } = read.read;
  if (value === null || value === undefined) return 'skip';
  if (typeof value !== 'object' || Array.isArray(value)) return undefined;
  const said = (value as Record<string, unknown>).permissionMode;
  if (said === undefined || said === null) return 'skip';
  return said === 'auto' || said === 'skip' ? said : undefined;
};

/** The one read-only line about permissions: it is the machine's choice, not the project's. */
export const permissionWords = (mode: PermissionMode): string =>
  mode === 'skip'
    ? 'Ferrets act without asking (this machine’s choice).'
    : 'Ferrets ask before they run risky commands (this machine’s choice).';

/** Where new worktrees of this project go: the machine's managed root, then the project's own folder under it. */
export const worktreeRootOf = (
  managedRoot: string | undefined,
  project: { readonly id: string; readonly name: string },
): string | undefined =>
  managedRoot === undefined ? undefined : `${managedRoot.replace(/\/+$/u, '')}/${projectGroup(project)}/`;

/** "Found 6 worktrees Git lists but Ferretry does not track. Adopting keeps them where they are." */
export const strayWords = (count: number): string =>
  `Found ${count} worktree${count === 1 ? '' : 's'} Git lists but Ferretry does not track. Adopting keeps ${count === 1 ? 'it' : 'them'} where ${count === 1 ? 'it is' : 'they are'}.`;
