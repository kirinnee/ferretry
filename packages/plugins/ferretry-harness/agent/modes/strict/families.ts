// Ported from anomalyco/opencode@f4e363c8295fa90a03dddc451882fffe8fbce357:packages/opencode/src/session/system.ts — MIT, Copyright (c) 2025 opencode. Changes: pure functions over a plain model/environment record instead of Effect services; skills, MCP and project-reference blocks are left to the caller.
import ANTHROPIC from './prompts/anthropic.txt' with { type: 'text' };
import BEAST from './prompts/beast.txt' with { type: 'text' };
import CODEX from './prompts/codex.txt' with { type: 'text' };
import DEFAULT from './prompts/default.txt' with { type: 'text' };
import GEMINI from './prompts/gemini.txt' with { type: 'text' };
import GPT from './prompts/gpt.txt' with { type: 'text' };
import ASTRA from './prompts/gpt-astra.txt' with { type: 'text' };
import KIMI from './prompts/kimi.txt' with { type: 'text' };
import META from './prompts/meta.txt' with { type: 'text' };
import TRINITY from './prompts/trinity.txt' with { type: 'text' };
import type { ModelInfo } from './model.ts';

/** The prompt families, named by their upstream file. */
export type PromptFamily =
  | 'anthropic'
  | 'beast'
  | 'codex'
  | 'default'
  | 'gemini'
  | 'gpt'
  | 'gpt-astra'
  | 'kimi'
  | 'meta'
  | 'trinity';

/** The verbatim upstream texts (meta still holds its `{{MODEL_NAME}}` placeholder). */
export const FAMILY_TEXT: Readonly<Record<PromptFamily, string>> = {
  anthropic: ANTHROPIC,
  beast: BEAST,
  codex: CODEX,
  default: DEFAULT,
  gemini: GEMINI,
  gpt: GPT,
  'gpt-astra': ASTRA,
  kimi: KIMI,
  meta: META,
  trinity: TRINITY,
};

/** Providers whose every model is a Kimi model (upstream checks `model.providerID`). */
const KIMI_PROVIDERS: readonly string[] = ['kimi-for-coding', 'moonshotai', 'moonshotai-cn'];

/**
 * Which family a model belongs to, by substring of its id, in upstream's exact order (the first match wins, so
 * `gpt-6-codex` is astra and `o1-claude` is beast).
 */
export const familyOf = (model: Pick<ModelInfo, 'apiId' | 'providerId'>): PromptFamily => {
  const id = model.apiId;
  if (id.includes('muse')) return 'meta';
  if (id.includes('gpt-4') || id.includes('o1') || id.includes('o3')) return 'beast';
  if (id.includes('gpt')) {
    if (id.includes('gpt-6')) return 'gpt-astra';
    if (id.includes('codex')) return 'codex';
    return 'gpt';
  }
  if (id.includes('gemini-')) return 'gemini';
  if (id.includes('claude')) return 'anthropic';
  if (id.toLowerCase().includes('trinity')) return 'trinity';
  if (id.toLowerCase().includes('kimi') || KIMI_PROVIDERS.includes(model.providerId)) return 'kimi';
  return 'default';
};

/** The system prompt for a model: its family's text, with the Meta model name filled in. */
export const familyPrompt = (model: Pick<ModelInfo, 'apiId' | 'providerId'>): string => {
  const family = familyOf(model);
  if (family !== 'meta') return FAMILY_TEXT[family];
  const name = model.apiId.includes('muse-glimmer') ? 'Muse Glimmer' : 'Muse Spark';
  return FAMILY_TEXT.meta.replaceAll('{{MODEL_NAME}}', name);
};

/** What the environment block states about the machine and the work folder. */
export interface EnvironmentFacts {
  /** The directory the agent works in. */
  readonly directory: string;
  /** The workspace root (the git worktree root, else the directory). */
  readonly worktree: string;
  readonly isGitRepo: boolean;
  readonly platform: string;
  /** Injected so the block is reproducible; upstream reads `new Date()`. */
  readonly now: Date;
}

/** The `<env>` block, line for line as upstream `SystemPrompt.environment` writes it. */
export const environmentBlock = (model: Pick<ModelInfo, 'apiId' | 'providerId'>, env: EnvironmentFacts): string =>
  [
    `You are powered by the model named ${model.apiId}. The exact model ID is ${model.providerId}/${model.apiId}`,
    `Here is some useful information about the environment you are running in:`,
    `<env>`,
    `  Working directory: ${env.directory}`,
    `  Workspace root folder: ${env.worktree}`,
    `  Is directory a git repo: ${env.isGitRepo ? 'yes' : 'no'}`,
    `  Platform: ${env.platform}`,
    `  Today's date: ${env.now.toDateString()}`,
    `</env>`,
  ].join('\n');

/** A project reference the model may read when relevant (upstream `available_references`). */
export interface ProjectReference {
  readonly name: string;
  readonly path: string;
  readonly description?: string;
}

/** The references block; undefined when no reference has a description, as upstream. */
export const referencesBlock = (references: readonly ProjectReference[]): string | undefined => {
  const described = references.filter(reference => reference.description !== undefined);
  if (described.length === 0) return undefined;
  return [
    'Project references provide additional directories that can be accessed when relevant.',
    '<available_references>',
    ...described
      .toSorted((a, b) => a.name.localeCompare(b.name))
      .flatMap(reference => [
        '  <reference>',
        `    <name>${reference.name}</name>`,
        `    <path>${reference.path}</path>`,
        ...(reference.description === undefined ? [] : [`    <description>${reference.description}</description>`]),
        '  </reference>',
      ]),
    '</available_references>',
  ].join('\n');
};

/** The skills block (upstream `SystemPrompt.skills`); the caller supplies the verbose skill list text. */
export const skillsBlock = (verboseList: string): string =>
  [
    'Skills provide specialized instructions and workflows for specific tasks.',
    'Use the skill tool to load a skill when a task matches its description.',
    verboseList,
  ].join('\n');

/**
 * The system array in the order upstream `prompt.ts` builds it: environment, instruction files, MCP instructions,
 * skills. The family prompt is the provider-level system message that goes before all of these.
 */
export const systemParts = (input: {
  readonly model: ModelInfo;
  readonly env: EnvironmentFacts;
  readonly references?: readonly ProjectReference[];
  readonly instructions?: readonly string[];
  readonly mcpInstructions?: string;
  readonly skills?: string;
}): readonly string[] => {
  const refs = referencesBlock(input.references ?? []);
  return [
    familyPrompt(input.model),
    environmentBlock(input.model, input.env),
    ...(refs ? [refs] : []),
    ...(input.instructions ?? []),
    ...(input.mcpInstructions ? [input.mcpInstructions] : []),
    ...(input.skills ? [input.skills] : []),
  ];
};
