import type { Word } from '@ferretry/kernel/contract';
import type { RegistryItemKind } from './wire.ts';

const ITEM_KIND_LABELS: Readonly<Record<RegistryItemKind, string>> = {
  skill: 'Skill',
  mcp: 'MCP server',
  tool: 'Tool',
  plugin: 'Code plugin',
  artifact: 'File',
};
export const registryItemKindLabel = (kind: RegistryItemKind): string => ITEM_KIND_LABELS[kind];

/** Registries' glossary entries (§2.3). */
export const REGISTRIES_WORDS = [
  { word: 'registry', means: 'a shareable list of items' },
  {
    word: 'item',
    means: 'one shareable thing: an MCP server, skill, shell, recipe, layout, theme …',
    insteadOf: ['component'],
  },
  { word: 'share', means: 'giving a registry to someone', insteadOf: ['invite'] },
  { word: 'member', means: 'a person you share with' },
] as const satisfies readonly Word[];
