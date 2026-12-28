/**
 * A repository's own deny and ask rules for a path, as the PIN carries them (docs/repo-trust.md › The pin). Pure.
 *
 * A permission rule whose path starts with ONE slash (`Read(/private/**)`) is relative to a folder, not to the disk: MEASURED on
 * Claude Code 2.1.327 (real Claude, bypassPermissions and auto), live it names the WORKING folder — also when the rule stands in
 * the main checkout's `settings.local.json` of a linked worktree, or in the repository root's `settings.local.json` seen from a
 * subfolder. The pin moves the repository's settings into the launch's own `--settings` file, which sits in the ferret's home, so
 * the same rule would name a folder of the HOME: it would name nothing, and the deny or ask would be lost without a word. So, in the
 * PIN only, such a rule is written as the absolute `//<working folder>/…` it means live.
 *
 * Only deny and ask (this may only tighten: allow is left as it is), only the tools whose path rules Claude honours
 * ({@link PATH_RULE_TOOLS}: measured, `Write`, `NotebookEdit`, `MultiEdit`, `Glob` and `Grep` rules block nothing), only a rule of the
 * exact form `Tool(/path)`. Everything else (`//abs`, `~/`, `./`, a relative path, `Bash(...)`, a rule with a sign or a space
 * before the tool, a rule that is not a string) is untouched.
 *
 * The folder's own name may hold signs a rule reads as a pattern. MEASURED: a backslash before `*`, `[` or `]` makes the rule name that
 * folder and nothing else ({@link ESCAPED_IN_FOLDER}); unescaped they miss the folder (the deny is lost). A `?` is LEFT as it is: a
 * backslash before it, or a character class `[?]`, makes the rule miss its own folder, while the bare `?` denies it (and at most a
 * folder one letter apart, which is the safe direction). A name with a backslash, a newline or another control sign has no spelling
 * that works: the start is refused ({@link RulePathRefusal}) — and only when a rule of this kind is really there.
 */
import { McpDocumentUnreadable } from '../inventory/service.ts';

/** The tools whose `Tool(path)` rules Claude honours (measured live); the others take no path rule. */
const PATH_RULE_TOOLS: readonly string[] = ['Read', 'Edit'];

/** Signs in a folder's name that a path rule reads as a pattern and that a backslash makes literal (measured; `?` is not one of them). */
const ESCAPED_IN_FOLDER = '*[]';

const RULE = /^(?<tool>[A-Za-z]+)\((?<path>\/(?!\/).*)\)$/su;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The start is refused: a rule would have to name this folder and no safe spelling of it is known. */
export class RulePathRefusal extends McpDocumentUnreadable {
  constructor(
    readonly kind: string,
    /** The rule as the file holds it: it may carry a stored secret, so a sentence names it only after it is masked ({@link sentenceAbout}). */
    readonly rule: string,
  ) {
    super(sentenceAbout(kind, rule));
  }
}

/** A rule shown in a sentence: cut where it is very long (the line that carries the sentence is limited). Mask FIRST, then cut. */
const shown = (rule: string): string => (rule.length > 120 ? `${rule.slice(0, 120)}…` : rule);

/** The refusal's sentence for a rule (already masked, as the caller has it). */
export const sentenceAbout = (kind: string, rule: string): string =>
  `The ${kind} rule ${shown(rule)} starts with one slash, which names this folder, and the folder's name holds a sign no rule can spell. Write the rule without the leading slash (as private/**), or rename the folder.`;

/** The folder written so a rule names it. Throws {@link RulePathRefusal}, naming the rule, for a name with no safe spelling. */
function folderInRule(folder: string, kind: string, rule: string): string {
  // The root folder '/' is '' once its slash is dropped: the rule is then `Read(//p)`.
  const named = folder.replace(/\/+$/u, '');
  // A backslash, a newline or another control sign cannot be told apart from the rule's own syntax (measured: no variant names it).
  if (!folder.startsWith('/') || [...named].some(sign => sign.charCodeAt(0) < 32 || sign === '\\' || sign === '\x7f'))
    throw new RulePathRefusal(kind, rule);
  return [...named].map(sign => (ESCAPED_IN_FOLDER.includes(sign) ? `\\${sign}` : sign)).join('');
}

/** One rule: a file rule of a path tool with exactly one leading slash becomes absolute under `folder`; any other is returned as it is. */
function anchored(rule: unknown, folder: string, kind: string): unknown {
  if (typeof rule !== 'string') return rule;
  const found = RULE.exec(rule);
  if (found?.groups === undefined || !PATH_RULE_TOOLS.includes(found.groups.tool as string)) return rule;
  return `${found.groups.tool}(/${folderInRule(folder, kind, rule)}${found.groups.path})`;
}

/**
 * The document with its deny and ask path rules anchored to `folder`, the working folder the rules mean live. A document that holds
 * none is returned as it is (the same object).
 */
export function anchorRulePaths(document: Record<string, unknown>, folder: string): Record<string, unknown> {
  const permissions = document.permissions;
  if (!isRecord(permissions)) return document;
  const next: Record<string, unknown> = { ...permissions };
  let changed = false;
  for (const key of ['deny', 'ask'] as const) {
    const rules = permissions[key];
    if (!Array.isArray(rules)) continue;
    const rewritten = rules.map(rule => anchored(rule, folder, key));
    if (rewritten.some((rule, at) => rule !== rules[at])) {
      next[key] = rewritten;
      changed = true;
    }
  }
  return changed ? { ...document, permissions: next } : document;
}
