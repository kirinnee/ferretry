/**
 * WHAT CLAUDE CODE'S FIRST CALL IS SPARED IN A FERRET: the tools and skills of its own that Ferretry has another way for, or that no
 * ferret uses. Each one's description is sent with every start, so a ferret that never calls it still pays for it.
 * Written beneath the settings of the ferret's profile and project, which can switch any of it back on
 * (`daemon/lib/harness/light-start.ts`, docs/launch-settings.md).
 */

/** The tools left out. Denying a tool takes its description out of the start as well (measured on Claude Code 2.1.353). */
export const LIGHT_START_TOOLS = [
  'Artifact',
  // `fy wait` and `fy job wait` do this, and Ferretry sees them.
  'ScheduleWakeup',
  'ReportFindings',
  // Helpers Ferretry does not see; its own are `fy new` and `fy status --subtree`.
  'Workflow',
  'ListAgents',
] as const;

/** Claude's own switch for the Artifact tool. Once `false` in one settings file no other file turns it on again. */
export const ARTIFACT_SWITCH = 'enableArtifact';
export const ARTIFACT_TOOL = 'Artifact';

/** How much of a skill the model is shown, most first: Claude's own words (`on` is a skill nobody names). */
const SHOWN = ['on', 'name-only', 'user-invocable-only', 'off'] as const;
type Shown = (typeof SHOWN)[number];

/** `name-only` keeps a skill usable and leaves out its description; `off` hides it. */
export const LIGHT_START_SKILLS: Readonly<Record<string, Shown>> = {
  'anthropic-skills:android-widget-builder': 'off',
  'anthropic-skills:iphone-widget-builder': 'off',
  'anthropic-skills:docs': 'off',
  'anthropic-skills:docx': 'name-only',
  'anthropic-skills:pptx': 'name-only',
  'anthropic-skills:xlsx': 'name-only',
  'anthropic-skills:pdf': 'name-only',
  'anthropic-skills:google-workspace': 'off',
  'anthropic-skills:import-memory': 'off',
  'anthropic-skills:morning': 'off',
  'anthropic-skills:built-in-browser': 'off',
  'anthropic-skills:chrome-browser': 'off',
  'anthropic-skills:computer-use': 'off',
  'anthropic-skills:deep-research': 'off',
  'anthropic-skills:skill-creator': 'name-only',
  'artifact-design': 'off',
  'artifact-diagramming': 'off',
  'artifact-capabilities': 'off',
  dataviz: 'name-only',
  'keybindings-help': 'off',
  'fewer-permission-prompts': 'off',
  loop: 'off',
  schedule: 'off',
  // Not `off`: that made the start LARGER (27,697 tokens against 21,147 with its name alone, measured on 2.1.353).
  'workflow-authoring': 'name-only',
  'plugin-authoring': 'off',
  'update-config': 'off',
  'code-review': 'name-only',
  'claude-api': 'name-only',
  simplify: 'name-only',
  'security-review': 'name-only',
  run: 'name-only',
  init: 'name-only',
};

const isFields = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** A tool's name, or a rule over what it is called with, on one line: `Workflow`, `Bash(rm:*)`, `mcp__shop__buy`. */
const DENY_RULE = /^[A-Za-z_][\w.-]{0,127}(?:\([^\p{Cc}]{0,300}\))?$/u;

/** `permissions` where nothing but `deny` differs, and `deny` only grew: what stood there stands there still, in the same order. */
function onlyDeniesMore(was: unknown, now: unknown): boolean {
  if (!isFields(now) || !(was === undefined || isFields(was))) return false;
  const before = was ?? {};
  if ([...Object.keys(before), ...Object.keys(now)].some(key => key !== 'deny' && !same(before[key], now[key])))
    return false;
  const denied = before.deny ?? [];
  const denies = now.deny;
  return (
    Array.isArray(denied) &&
    Array.isArray(denies) &&
    same(
      denies.filter(rule => denied.includes(rule)),
      denied,
    ) &&
    denies.every(rule => denied.includes(rule) || (typeof rule === 'string' && DENY_RULE.test(rule)))
  );
}

/**
 * `skillOverrides` where every skill that differs is shown less, whatever the other files of the profile say. They are laid over each
 * other and this one may be the last word, so a skill it did not name before may have been hidden by another: only `off` is less than
 * anything. A name that is taken out gives the word back to the other files, and waits.
 */
function onlyHidesMore(was: unknown, now: unknown): boolean {
  if (!isFields(now) || !(was === undefined || isFields(was))) return false;
  const before = was ?? {};
  return [...new Set([...Object.keys(before), ...Object.keys(now)])].every(name => {
    if (same(before[name], now[name])) return true;
    if (now[name] === 'off') return true;
    const from = SHOWN.indexOf(before[name] as Shown);
    return from >= 0 && SHOWN.indexOf(now[name] as Shown) >= from;
  });
}

/**
 * Whether one top-level key's change only takes away: it denies more, hides a skill, or switches Artifact off. Such a change needs
 * nobody's yes. Taking a rule out, showing a skill again and any other key of `permissions` (`allow`, `ask`, a mode) are none.
 */
export function onlyMakesLighter(key: string, was: unknown, now: unknown): boolean {
  switch (key) {
    case 'permissions':
      return onlyDeniesMore(was, now);
    case 'skillOverrides':
      return onlyHidesMore(was, now);
    case ARTIFACT_SWITCH:
      return now === false;
    default:
      return false;
  }
}
