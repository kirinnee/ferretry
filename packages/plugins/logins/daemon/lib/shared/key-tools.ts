/**
 * THE TOOLS THAT SPEND A SHARED PROVIDER KEY (docs/provider-presets.md): dsh spends a DeepSeek platform key, the same one Claude Code,
 * Codex and OpenCode spend from a DeepSeek login. Unlike a tool that owns its own key variable (GitHub Copilot's token), such a tool
 * takes NOTHING from the login's other spenders: it is one more harness of the same login, and it is handed ONE variable — the
 * key, under the name that tool reads — and nothing else the login carries (not the Anthropic endpoint, not another provider's key).
 *
 * A login is dsh's when it is made from the provider's preset (DeepSeek's Claude Code half carries the same key as
 * `ANTHROPIC_AUTH_TOKEN`), or, with no preset at all, when it carries that variable itself. A login made from ANOTHER preset is
 * never dsh's: the declared preset decides, never which variables the login happens to carry. Pure.
 */

export interface KeyTool {
  /** The harness key that spends the key. */
  readonly tool: string;
  /** The one variable the tool reads the key from. */
  readonly variable: string;
  /** The provider preset whose other variables carry the same key, so a login written for another tool still drives this one. */
  readonly preset: string;
  /** Those other variables, in the order they are tried. */
  readonly carriers: readonly string[];
}

export const KEY_TOOLS: readonly KeyTool[] = [
  { tool: 'dsh', variable: 'DEEPSEEK_API_KEY', preset: 'deepseek', carriers: ['ANTHROPIC_AUTH_TOKEN'] },
];

/** The fields of a login this module reads. */
export interface KeyCarrier {
  readonly store: 'host' | 'ferretry' | 'environment';
  readonly preset?: string | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly claude?: { readonly env?: Readonly<Record<string, string>> | undefined } | undefined;
  readonly codex?: { readonly env?: Readonly<Record<string, string>> | undefined } | undefined;
}

/** The tool whose key variable this harness key is, or nothing. */
export const keyToolOf = (harness: string): KeyTool | undefined => KEY_TOOLS.find(item => item.tool === harness);

/** What the login holds under `name`, the half's own winning over the shared setting (as a launch reads it). */
const held = (login: KeyCarrier, name: string): string | undefined =>
  login.codex?.env?.[name] ?? login.claude?.env?.[name] ?? login.env?.[name];

/** The reference (`${secret:NAME}`) the login keeps the tool's key under, or nothing when this login is not the tool's. */
function keyReference(login: KeyCarrier, tool: KeyTool): string | undefined {
  if (login.store !== 'environment') return undefined;
  // The DECLARED preset decides, as for the exclusive tools: a login made from another provider's preset is not dsh's however many
  // variables it carries, so a supplemental key cannot take it over. Only a login with no preset is read by its variable names.
  if (login.preset !== undefined && login.preset !== tool.preset) return undefined;
  const own = held(login, tool.variable);
  if (own !== undefined) return own;
  if (login.preset !== tool.preset) return undefined;
  for (const name of tool.carriers) {
    const found = held(login, name);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Every key tool this login drives, in the table's order. */
export const keyToolsOf = (login: KeyCarrier): readonly string[] =>
  KEY_TOOLS.filter(tool => keyReference(login, tool) !== undefined).map(tool => tool.tool);

/** What a key tool is handed from a login: the key variable alone. Absent when the login is not the tool's. */
export function keyToolEnv(login: KeyCarrier, tool: KeyTool): Readonly<Record<string, string>> | undefined {
  const reference = keyReference(login, tool);
  return reference === undefined ? undefined : { [tool.variable]: reference };
}
