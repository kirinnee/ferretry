/**
 * "Bring your setup over?" AS DATA (pure: no React, no client, no clock). One choice per tool the person ticked and the scan
 * found something for: bring everything (the default), choose item by item, or start fresh. Names and ids only.
 */
import type { AccountChange, ImportItemId } from '../../../contract/index.ts';
import { plural } from './mapping-words.ts';
import { counts, importChange, type ToolModel } from './model.ts';

export type SetupMode = 'everything' | 'choose' | 'fresh';

/** What each tool starts on: bring everything it holds (the pick the flow's counter and the first run always made). */
const DEFAULT_SETUP_MODE: SetupMode = 'everything';

/** What the person said for one tool. `left` and `declined` are what a Choose unticked; `tickedEnv` the GitHub tokens ticked. */
export interface ToolChoice {
  readonly mode: SetupMode;
  readonly left: ReadonlySet<ImportItemId>;
  readonly tickedEnv: ReadonlySet<string>;
  readonly declined: ReadonlySet<string>;
}

export const startingChoice: ToolChoice = {
  mode: DEFAULT_SETUP_MODE,
  left: new Set(),
  tickedEnv: new Set(),
  declined: new Set(),
};

/**
 * The tools the page asks about: ticked on "Which AI tools" (`step.picked`; before that was answered, every tool on the machine),
 * on this machine, with something to bring. A tool with nothing to bring has nothing to ask.
 */
export const toolsToAsk = (
  models: Readonly<Record<string, ToolModel>>,
  picked: readonly string[] | undefined,
): readonly ToolModel[] =>
  Object.values(models).filter(
    model => model.installed && !model.empty && (picked === undefined || picked.includes(model.harness)),
  );

/** "Amazon Bedrock (profile acme), 7 settings, 1 MCP server, 1 skill, CLAUDE.md": what Bring everything brings, in the order a person thinks of it. */
export function bringWords(model: ToolModel): string {
  const group = (key: string) => model.groups.find(entry => entry.key === key);
  const settings = group('settings')?.items[0]?.count;
  const mcp = group('mcp')?.items.length ?? 0;
  const skills = group('skill')?.items.length ?? 0;
  const profiles = group('profile')?.items.length ?? 0;
  const instructions = group('instructions')?.items[0]?.label;
  return [
    model.runsOn === undefined
      ? null
      : model.runsOn.detail === undefined
        ? model.runsOn.name
        : `${model.runsOn.name} (${model.runsOn.detail})`,
    settings === undefined ? null : plural(settings, 'setting'),
    mcp === 0 ? null : plural(mcp, 'MCP server'),
    skills === 0 ? null : plural(skills, 'skill'),
    profiles === 0 ? null : plural(profiles, 'profile'),
    instructions ?? null,
  ]
    .filter((part): part is string => part !== null)
    .join(', ');
}

/** How many things a tool holds that a Choose can tick. */
export const foundCount = (model: ToolModel): number => counts(model, new Set()).taken;

/** What one tool's choice brings, as the daemon's one `setup.import` change; `null` when it brings nothing. */
export function changeFor(model: ToolModel, choice: ToolChoice): AccountChange | null {
  if (choice.mode === 'fresh') return null;
  const chosen = choice.mode === 'choose';
  const left = chosen ? choice.left : new Set<ImportItemId>();
  // A Choose with everything unticked (and every changed source declined) imports nothing.
  if (chosen && counts(model, left).taken === 0 && model.updates.every(update => choice.declined.has(update.reference)))
    return null;
  return importChange(
    model,
    left,
    model.suggestedName,
    chosen ? choice.tickedEnv : new Set(),
    chosen ? choice.declined : new Set(),
  );
}
