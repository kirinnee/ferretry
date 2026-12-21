/**
 * The item as THIS machine holds it now, rebuilt so the diff compares what is installed with what is offered
 * (docs/registry.md § See changes). Pure: the service reads the disk and the store, this only shapes it.
 *
 * Two jobs besides assembling the item. The installer replaced `${secret:NAME}` placeholders with the person's own
 * secret (a runtime) or variable (a project), so those values are mapped BACK to the placeholder the item uses —
 * otherwise every environment line would show as changed. And a file too big to show is not read, so it is put
 * back into the answer as an entry that says so.
 */
import { envEntryRefused, firstRefusedWord } from '@ferretry/core-vault/contract';
import type { McpComponentRecord } from '../shared-registries/mcp-source.ts';
import {
  type RegistryChanges,
  type RegistryMcpSetup,
  RegistryMcpSetupSchema,
  type RegistrySecretBindings,
  type RegistryReviewItem,
} from '../boundary.ts';

type SkillItem = Extract<RegistryReviewItem, { kind: 'skill' }>;
type McpItem = Extract<RegistryReviewItem, { kind: 'mcp' }>;

const PLACEHOLDER = /^\$\{secret:([A-Za-z0-9_.-]+)\}$/u;
const PROJECT_VARIABLE = /^\$\{([A-Z_][A-Z0-9_]*)\}$/u;
/** A project install writes the person's own variable as `${NAME}`; the contract spells a filled value `${secret:NAME}`. */
const asPlaceholder = (text: string): string => {
  const variable = PROJECT_VARIABLE.exec(text)?.[1];
  return variable === undefined ? text : `\${secret:${variable}}`;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `item` with the files it has on disk now, at the version the install recorded. */
export function skillAsInstalled(
  item: SkillItem,
  version: number | undefined,
  files: ReadonlyMap<string, string>,
): SkillItem {
  return {
    ...item,
    itemVersion: version,
    skill: { ...item.skill, files: [...files].map(([path, content]) => ({ path, content })) },
  };
}

/** `item` with the server it has on disk now, at the version the install recorded. */
export const mcpAsInstalled = (item: McpItem, version: number | undefined, mcp: RegistryMcpSetup): McpItem => ({
  ...item,
  itemVersion: version,
  mcp,
});

/**
 * What stands, on the INSTALLED side of a diff, for a credential the person typed into their own server. A registry
 * refuses to carry one (the one hide rule), so the setup read from this machine could not be rebuilt as a setup at all
 * and the diff would vanish; one star is too short to be a credential, never equals what a registry offers, and shows
 * nothing, so the entry reads as changed and hidden, as it always has.
 */
const STAND_IN = '*';

/** The words of a command line with each one a registry refuses replaced by {@link STAND_IN}. */
const withoutCredentialWords = (args: readonly string[], command: string | undefined): readonly string[] => {
  const refused = (arg: string, index: number): boolean =>
    firstRefusedWord([arg], index === 0 ? command : args[index - 1]) !== -1;
  return args.map((arg, index) => (refused(arg, index) ? STAND_IN : arg));
};

/** An environment with each value that holds a credential written out replaced by {@link STAND_IN}; a pointer stays. */
const withoutCredentialValues = (env: Readonly<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(env).map(([name, value]) => [name, envEntryRefused(name, value) ? STAND_IN : value]),
  );

/** A server this machine holds, as the installed side of a diff: no credential in its arguments or environment. */
export const withoutCredentials = (record: McpComponentRecord): McpComponentRecord => ({
  ...record,
  ...(record.args === undefined ? {} : { args: [...withoutCredentialWords(record.args, record.command)] }),
  ...(record.env === undefined ? {} : { env: withoutCredentialValues(record.env) }),
});

const mappedEnv = (env: unknown): unknown =>
  isRecord(env)
    ? Object.fromEntries(
        Object.entries(env).map(([name, text]) => [name, typeof text === 'string' ? asPlaceholder(text) : text]),
      )
    : {};

const isStrings = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every(item => typeof item === 'string');

/** A `.mcp.json` entry as the contract's setup, or `undefined` when it is not a shape an install writes. */
export function setupOfProjectEntry(entry: unknown): RegistryMcpSetup | undefined {
  if (!isRecord(entry)) return undefined;
  const command = typeof entry.command === 'string' ? entry.command : undefined;
  const args = entry.args ?? [];
  const env = mappedEnv(entry.env);
  const candidate =
    entry.type === 'http'
      ? { transport: 'url', url: entry.url }
      : {
          transport: 'command',
          command: entry.command,
          args: isStrings(args) ? withoutCredentialWords(args, command) : args,
          env:
            isRecord(env) && Object.values(env).every(value => typeof value === 'string')
              ? withoutCredentialValues(env as Record<string, string>)
              : env,
        };
  const parsed = RegistryMcpSetupSchema.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

/**
 * The setup with every value the installer filled in turned back into the placeholder it came from. `bindings`
 * is what the install recorded (placeholder → the person's variable or secret, or `null`); `offered` is the setup
 * being compared against, which settles a variable two placeholders were bound to, and which names a
 * placeholder the install left unbound (so it is on disk as nothing at all).
 */
export function withPlaceholders(
  setup: RegistryMcpSetup,
  offered: RegistryMcpSetup,
  bindings: RegistrySecretBindings,
): RegistryMcpSetup {
  if (setup.transport !== 'command') return setup;
  const wanted = offered.transport === 'command' ? offered.env : {};
  const env: Record<string, string> = {};
  for (const [name, text] of Object.entries(setup.env)) {
    const own = PLACEHOLDER.exec(text)?.[1];
    const candidates = Object.entries(bindings)
      .filter(([, target]) => own !== undefined && target === own)
      .map(([placeholder]) => placeholder)
      .toSorted();
    const used = PLACEHOLDER.exec(wanted[name] ?? '')?.[1];
    const placeholder = used !== undefined && candidates.includes(used) ? used : candidates[0];
    env[name] = placeholder === undefined ? text : `\${secret:${placeholder}}`;
  }
  for (const [name, text] of Object.entries(wanted)) {
    const placeholder = PLACEHOLDER.exec(text)?.[1];
    if (placeholder !== undefined && bindings[placeholder] === null && !Object.hasOwn(env, name)) env[name] = text;
  }
  return { ...setup, env };
}

const skillFileLabel = (path: string): string => `Skill file ${path}`;

/**
 * `changes` with the files that could not be read marked as what they are: too big (or not text) to show. A file
 * the offered version also has replaces the entry the diff drew for it; one it no longer has is added as removed.
 */
export function withUnreadableFiles(
  changes: RegistryChanges,
  unreadable: readonly string[],
  offered: SkillItem,
): RegistryChanges {
  const offeredPaths = new Set(offered.skill.files.map(file => file.path));
  const labels = new Set(unreadable.map(skillFileLabel));
  const kept = changes.entries.filter(entry => !labels.has(entry.label));
  const marked = unreadable.map(path => ({
    label: skillFileLabel(path),
    change: offeredPaths.has(path) ? ('changed' as const) : ('removed' as const),
    document: true,
    tooLarge: true as const,
  }));
  return { ...changes, entries: [...marked, ...kept] };
}
