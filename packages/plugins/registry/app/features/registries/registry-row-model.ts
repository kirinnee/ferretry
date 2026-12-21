import { publicOriginWords, linkOriginWords } from '../../../contract/wire/provenance-words.ts';
/**
 * What a skill or MCP row says about registries, worked out from the two lists the machine already
 * answers: its own registries and the installs it recorded. Pure functions; the row only draws them.
 */

import {
  type RegistryInstall,
  type RegistryItemSource,
  type OwnedRegistry,
  type OwnedRegistryItem,
  type OwnedSharedItem,
  revealHidden,
} from '../../../contract/wire/index.ts';

/** One of this machine's registries that holds the row's item, and the item as that registry lists it. */
export interface OwnedMatch {
  readonly registry: OwnedRegistry;
  readonly item: OwnedRegistryItem;
}

const isPath = (value: string): boolean => value.includes('/') || value.includes('\\');

/**
 * The registries of this machine that hold the item a row points at, matched by source: the exact SKILL.md
 * path or the exact server id. A source that is only a skill's name (a list that does not know paths)
 * matches by name. A withdrawn item is not held any more.
 */
export function ownedMatches(registries: readonly OwnedRegistry[], source: RegistryItemSource): readonly OwnedMatch[] {
  if (source.kind === 'tool') return [];
  const matches: OwnedMatch[] = [];
  for (const registry of registries) {
    for (const item of registry.items) {
      if (item.withdrawnAt !== undefined) continue;
      const held =
        source.kind === 'plugin'
          ? item.source.kind === 'plugin' && item.source.name === source.plugin
          : source.kind === 'mcp'
            ? item.source.kind === 'mcp' && item.source.id === source.mcp
            : item.source.kind === 'skill' &&
              (isPath(source.skill) ? item.source.path === source.skill : item.name === source.skill);
      if (held) matches.push({ registry, item });
    }
  }
  return matches;
}

/** The shared item that stands for this row: the one whose current version came from the same source. */
export function sharedItemFor(
  items: readonly OwnedSharedItem[],
  source: RegistryItemSource,
): OwnedSharedItem | undefined {
  if (source.kind === 'tool') return undefined;
  const path = source.kind === 'skill' && isPath(source.skill);
  return items.find(item =>
    source.kind === 'plugin'
      ? item.source.kind === 'plugin' && item.source.name === source.plugin
      : source.kind === 'mcp'
        ? item.source.kind === 'mcp' && item.source.id === source.mcp
        : item.source.kind === 'skill' && (path ? item.source.path === source.skill : item.name === source.skill),
  );
}

/** The newest version any of this machine's registries holds for the item, or `null`. */
export function ownedVersion(matches: readonly OwnedMatch[]): number | null {
  let newest: number | null = null;
  for (const { item } of matches) {
    for (const entry of item.versions) if (newest === null || entry.version > newest) newest = entry.version;
  }
  return newest;
}

export interface RowChips {
  /** "v3": shown for an item in one of this machine's registries. `null` when no version is known. */
  readonly version: string | null;
  /** "from Ines · v2": shown for an item a registry install wrote. `null` for the rest. */
  readonly from: { readonly text: string; readonly title: string } | null;
}

/** "v3" */
export const versionChip = (version: number): string => `v${version}`;

/**
 * The chips a row carries. An item a registry install wrote shows where it came from and the version it
 * is pinned to; the rest show the version one of this machine's registries holds, when one does.
 */
export function rowChips(installs: readonly RegistryInstall[], matches: readonly OwnedMatch[]): RowChips {
  const [install] = installs;
  if (install !== undefined) {
    if (install.removed === true)
      return {
        version: null,
        from: {
          text: 'Removed in Settings › Plugins',
          title: 'Uninstall forgets this receipt and leaves local plugins untouched.',
        },
      };
    if (install.provenance.source === 'public')
      return {
        version: null,
        from: { text: publicOriginWords(install.provenance), title: publicOriginWords(install.provenance) },
      };
    if (install.provenance.source === 'link')
      return {
        version: null,
        from: {
          text: revealHidden(linkOriginWords(install.provenance)),
          title: revealHidden(linkOriginWords(install.provenance)),
        },
      };
    const publisher = revealHidden(install.provenance.publisherName);
    return {
      version: null,
      from: {
        text: `from ${publisher} · ${versionChip(install.provenance.version)}`,
        title: `From ${revealHidden(install.provenance.registryName)} (${publisher}), pinned to version ${install.provenance.version}`,
      },
    };
  }
  const version = ownedVersion(matches);
  return { version: version === null ? null : versionChip(version), from: null };
}

/**
 * Publish is for what this machine could share: not for what someone else's registry wrote here, which this
 * machine does not own.
 */
export const canAdd = (installs: readonly RegistryInstall[]): boolean => installs.length === 0;

/** The ⋯ menu's label for Uninstall: bare for the usual one install, naming the registry when there are several. */
export const removeLabel = (install: RegistryInstall, several: boolean): string =>
  several
    ? `Uninstall (from ${revealHidden(install.provenance.source === 'registry' ? install.provenance.registryName : install.provenance.source === 'link' ? 'a signed link' : new URL(install.provenance.url).hostname)})`
    : 'Uninstall';
