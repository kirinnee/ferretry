/**
 * Which CLIs a login drives, and what each one is given (docs/provider-presets.md § One login, both
 * CLIs).
 *
 * A sign-in login drives the one CLI it signed in to. An ENVIRONMENT login drives one CLI too — its
 * `harness`, with its `env` and (Codex) its `codexProvider` at the top of the file — unless it has
 * HALVES: `claude:` and/or `codex:`, each with its own `env` (and, for Codex, its `codexProvider`). A
 * provider that serves both an Anthropic-compatible endpoint and a Responses endpoint is one login with
 * one secret and two halves, and a runtime on it runs whichever CLI it is for.
 *
 * With halves, the top-level `env` is SHARED: every half gets it, and a half's own variable of the same
 * name wins. `harness` still names one of the halves: the CLI a runtime on the login runs when nothing
 * else says (`./scope.ts` `runtimeHarness`).
 *
 * Pure.
 */
import { OWN_KEY_VARIABLES } from '../../../contract/own-key-tools.ts';
import { type HarnessKind, harnessKey, supportedKinds } from './harness.ts';
import type { CodexProvider } from './environment.ts';
import { keyToolsOf } from './key-tools.ts';
import { COPILOT_TOOL } from './copilot-half.ts';

/** What one CLI is given by a login: its variables, and — Codex — the model provider it points at. */
export interface CredentialHalf {
  readonly env: Readonly<Record<string, string>>;
  readonly codexProvider?: CodexProvider;
}

/** The fields of a login this module reads. */
export interface HalvedCredential {
  readonly harness: HarnessKind;
  readonly store: 'host' | 'ferretry' | 'environment';
  /** The preset the login was made from, when it was. */
  readonly preset?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly codexProvider?: CodexProvider;
  readonly claude?: { readonly env?: Readonly<Record<string, string>>; readonly codexProvider?: CodexProvider };
  readonly codex?: { readonly env?: Readonly<Record<string, string>>; readonly codexProvider?: CodexProvider };
  /** What GitHub Copilot is given on the owner's own provider (`./copilot-half.ts`). Not a CLI half: Copilot is a tool of the login. */
  readonly copilot?: { readonly env?: Readonly<Record<string, string>>; readonly codexProvider?: CodexProvider };
  /** What OpenCode is given on the owner's own provider (`./opencode-half.ts`). Not a CLI half: OpenCode is a tool of the login. */
  readonly opencode?: { readonly env?: Readonly<Record<string, string>>; readonly codexProvider?: CodexProvider };
}

const ORDER: readonly HarnessKind[] = supportedKinds();

/** Whether the login is written with `claude:` / `codex:` halves. */
export const hasHalves = (credential: HalvedCredential): boolean =>
  credential.store === 'environment' && (credential.claude !== undefined || credential.codex !== undefined);

/** Each CLI the login drives, with what that CLI is given. */
export function credentialHalves(credential: HalvedCredential): Partial<Record<HarnessKind, CredentialHalf>> {
  if (credential.store !== 'environment') return { [credential.harness]: { env: {} } };
  const shared = credential.env ?? {};
  if (!hasHalves(credential)) {
    return {
      [credential.harness]: {
        env: shared,
        ...(credential.codexProvider === undefined ? {} : { codexProvider: credential.codexProvider }),
      },
    };
  }
  const halves: Partial<Record<HarnessKind, CredentialHalf>> = {};
  for (const harness of ORDER) {
    const half = credential[harness];
    if (half === undefined) continue;
    halves[harness] = {
      env: { ...shared, ...half.env },
      ...(half.codexProvider === undefined ? {} : { codexProvider: half.codexProvider }),
    };
  }
  return halves;
}

/** The CLIs a login drives, Claude Code first. */
export const credentialHarnesses = (credential: HalvedCredential): readonly HarnessKind[] => {
  const halves = credentialHalves(credential);
  return ORDER.filter(harness => halves[harness] !== undefined);
};

/**
 * The tools beyond Claude Code and Codex that spend ONE key of their own (GitHub Copilot's token, Kiro's API key): the preset a login
 * for that tool is made from, and the one credential variable the tool is given.
 */
const EXCLUSIVE: readonly {
  readonly tool: string;
  readonly preset: string;
  readonly variable: string;
  /** What a person reads for the tool: a login made for it is named for it, never for the CLI its file is written under. */
  readonly label: string;
}[] = [
  { tool: 'copilot', preset: 'github-copilot-api-key', variable: OWN_KEY_VARIABLES.copilot, label: 'GitHub Copilot' },
  { tool: 'kiro', preset: 'kiro-api-key', variable: OWN_KEY_VARIABLES.kiro, label: 'Kiro' },
];

/** What a person reads for an exclusive tool; the tool's own key when it is none. */
export const exclusiveLabel = (tool: string): string => EXCLUSIVE.find(item => item.tool === tool)?.label ?? tool;

/** The built-in agent's two harness keys (`ferretry-free`, `ferretry-strict`): listed for a login only when `provider-plan` can plan it, never by `credentialHarnessKeys`. */
export const FERRETRY_HARNESS_KEYS: readonly string[] = ['ferretry-free', 'ferretry-strict'];

/** Those tools: the registered tools beyond Claude Code and Codex that a login can be made for by its key. */
export const SPENDER_TOOLS: readonly string[] = EXCLUSIVE.map(item => item.tool);

/** The tool whose key this variable is; absent for any other name. */
export const variableOwner = (name: string): string | undefined => EXCLUSIVE.find(item => item.variable === name)?.tool;

/** The one credential variable an exclusive tool is given; absent for any other harness. */
export const exclusiveVariable = (tool: string): string | undefined =>
  EXCLUSIVE.find(item => item.tool === tool)?.variable;

/**
 * The one tool whose key any of these variables is; absent when none, and absent when two tools' keys are named (nothing here
 * can say which one the login is for).
 */
export const variableSpender = (names: Iterable<string>): string | undefined => {
  const tools = new Set([...names].flatMap(name => variableOwner(name) ?? []));
  return tools.size === 1 ? [...tools][0] : undefined;
};

/** The one plain sentence a login that names two tools' keys and no preset is refused with. */
export const ambiguousLoginSentence = (login: string): string =>
  `Login ${login} holds keys for two different tools and was not made from a preset, so it is not clear which tool it is for; give each key its own login`;

/**
 * Who owns an environment login: an exclusive `tool` (its preset says so), the `shared` provider harnesses (Claude Code, Codex, OpenCode),
 * or nobody clearly (`ambiguous`). The DECLARED preset decides — never which variables the login happens to carry, so a supplemental
 * key cannot take a login over. Only a login with no preset falls back to its variable names, and two tools' keys there are ambiguous.
 */
export function loginOwner(
  credential: HalvedCredential,
): { readonly kind: 'tool'; readonly tool: string } | { readonly kind: 'shared' | 'ambiguous' } {
  if (credential.store !== 'environment') return { kind: 'shared' };
  // A login that is ONLY a copilot half (no CLI half, no shared variable) is the tool's own, whatever CLI word its file is written under.
  if (
    credential.copilot !== undefined &&
    credential.claude === undefined &&
    credential.codex === undefined &&
    credential.env === undefined
  )
    return { kind: 'tool', tool: COPILOT_TOOL };
  if (credential.preset !== undefined) {
    const declared = EXCLUSIVE.find(item => item.preset === credential.preset);
    return declared === undefined ? { kind: 'shared' } : { kind: 'tool', tool: declared.tool };
  }
  const tools = new Set(
    [credential.env, credential.claude?.env, credential.codex?.env].flatMap(env =>
      Object.keys(env ?? {}).flatMap(name => variableOwner(name) ?? []),
    ),
  );
  if (tools.size > 1) return { kind: 'ambiguous' };
  const [tool] = tools;
  return tool === undefined ? { kind: 'shared' } : { kind: 'tool', tool };
}

/**
 * Registered harnesses that can spend this login; OpenCode accepts environment logins only, Copilot and Kiro the login made for them.
 * An ambiguous login advertises what a keyless login would (a login must name a harness); every launch of it is refused instead.
 */
export const credentialHarnessKeys = (credential: HalvedCredential): readonly string[] => {
  const owner = loginOwner(credential);
  return owner.kind === 'tool'
    ? [owner.tool]
    : [
        ...credentialHarnesses(credential).map(harnessKey),
        // A tool of a SHARED provider key (dsh, on a DeepSeek login) comes in addition to these, never instead of one (`key-tools.ts`).
        ...(credential.store === 'environment'
          ? [
              'opencode',
              // GitHub Copilot is one more tool of a login that keeps a `copilot:` half, never instead of a CLI.
              ...(credential.copilot === undefined ? [] : [COPILOT_TOOL]),
              ...(owner.kind === 'shared' ? keyToolsOf(credential) : []),
            ]
          : []),
      ];
};

/** What `harness` is given by the login, or `undefined` when the login does not drive it. */
export const credentialHalf = (credential: HalvedCredential, harness: HarnessKind): CredentialHalf | undefined =>
  credentialHalves(credential)[harness];

/**
 * Every variable the login sets for any CLI, a half's own winning over the shared ones and Claude
 * Code's over Codex's for one name. For what judges where a CLI's key goes — a Test, a model list, the quota — never for a
 * launch, which reads one half. The tool halves (`copilot:`, `opencode:`) are NOT here: a key a tool half holds must never be
 * paired with an address another half sets, so a probe reads the CLI halves only, exactly as before they existed. What judges
 * the WHOLE login (its secrets, its edit) reads {@link credentialEnvironments} instead.
 */
export function credentialVariables(credential: HalvedCredential): Readonly<Record<string, string>> {
  const halves = credentialHalves(credential);
  return Object.assign({}, ...ORDER.toReversed().map(harness => halves[harness]?.env ?? {}));
}

/** The tool halves a login can keep beside its CLI halves, in the order a person reads them. */
export const TOOL_HALVES = ['copilot', 'opencode'] as const;
export type ToolHalf = (typeof TOOL_HALVES)[number];

/** A tool half's own variables (never merged with another half's), or `undefined` when the login keeps none. */
export const toolHalfEnv = (
  credential: HalvedCredential,
  tool: ToolHalf,
): Readonly<Record<string, string>> | undefined =>
  credential.store === 'environment' ? credential[tool]?.env : undefined;

/**
 * Every half's OWN variables, one record per half and never merged by name: the shared ones, each CLI half's own, then each
 * tool half's. What enumerates the secrets a login names (missing, orphaned): two halves may name one variable with two
 * different secrets, and a name-keyed merge would lose one of them.
 */
export function credentialEnvironments(credential: HalvedCredential): readonly Readonly<Record<string, string>>[] {
  if (credential.store !== 'environment') return [];
  return [
    credential.env ?? {},
    ...ORDER.map(harness => (hasHalves(credential) ? (credential[harness]?.env ?? {}) : {})),
    ...TOOL_HALVES.map(tool => toolHalfEnv(credential, tool) ?? {}),
  ];
}

/** The login's Codex model provider, whichever shape it is written in. */
export const credentialCodexProvider = (credential: HalvedCredential): CodexProvider | undefined =>
  credentialHalves(credential).codex?.codexProvider;
