import type { Word } from '@ferretry/kernel/contract';
import type { CatalogItemKind } from './wire.ts';

const ITEM_KIND_LABELS: Readonly<Record<CatalogItemKind, string>> = {
  skill: 'Skill',
  mcp: 'MCP server',
  tool: 'Tool',
  plugin: 'Code plugin',
  artifact: 'File',
};
export const catalogItemKindLabel = (kind: CatalogItemKind): string => ITEM_KIND_LABELS[kind];

/** Catalogs' glossary entries (§2.3). */
export const CATALOGS_WORDS = [
  { word: 'catalog', means: 'a shareable list of items' },
  {
    word: 'item',
    means: 'one shareable thing: an MCP server, skill, shell, recipe, layout, theme …',
    insteadOf: ['component'],
  },
  { word: 'share', means: 'giving a catalog to someone', insteadOf: ['invite'] },
  { word: 'member', means: 'a person you share with' },
] as const satisfies readonly Word[];
