import { revealHidden } from '../../../contract/wire/index.ts';
import type {
  RegistryChange,
  RegistryChanges,
  RegistryItemPreview,
  OwnedRegistry,
  OwnedRegistryItem,
  OwnedRegistryList,
  OwnedSharedItem,
  PublishedRegistryItem,
  WithdrawnRegistryItem,
} from '../../../contract/wire/index.ts';

/** Preserve line breaks, but show every terminal control and invisible format character as a code point. */
export const visibleText = (text: string): string =>
  revealHidden(text).replace(/[\t\r]/gu, character => (character === '\t' ? '⟨U+0009⟩' : '⟨U+000D⟩'));

export const visibleLine = (text: string): string => visibleText(text).replaceAll('\n', '⟨U+000A⟩');

const INDENT = '  ';

const plural = (count: number, singular: string): string => `${count} ${count === 1 ? singular : `${singular}s`}`;

const block = (text: string, indent: string): string =>
  text
    .split('\n')
    .map(line => (line === '' ? '' : `${indent}${line}`))
    .join('\n');

/** The sentence for a source that moved on, or is gone: what `ls` says so the owner knows to publish. */
function sourceMark(item: OwnedRegistryItem): string {
  switch (item.sourceState) {
    case undefined:
    case 'unchanged':
      return '';
    case 'changed':
      return ' · source changed since this version — publish to update';
    case 'unavailable':
      return ` · source unavailable${item.sourceNote === undefined ? '' : `: ${item.sourceNote}`}`;
    case 'withdrawn':
      return ` · withdrawn${item.withdrawnAt === undefined ? '' : ` ${item.withdrawnAt}`}`;
  }
}

function renderItem(item: OwnedRegistryItem): string {
  const latest = item.versions.at(-1);
  const version = latest === undefined ? '' : ` v${latest.version}`;
  return [
    `${INDENT}${item.kind} ${item.name}${version} (${item.itemId})${sourceMark(item)}`,
    `${INDENT}${INDENT}${item.summary}`,
  ].join('\n');
}

function renderRegistryBlock(registry: OwnedRegistry): string {
  const live = registry.items.filter(item => item.withdrawnAt === undefined).length;
  const role = registry.role === 'default' ? ' · default' : '';
  const head = `${registry.name} (${registry.id})${role} · revision ${registry.revision} · ${plural(live, 'item')} · ${registry.visibility}`;
  const description = registry.description === '' ? [] : [`${INDENT}${registry.description}`];
  return [head, ...description, ...registry.items.map(renderItem)].join('\n');
}

/** Every registry on this machine, with its items and the ones whose source changed. */
export function renderRegistryList(list: OwnedRegistryList): string {
  if (list.registries.length === 0) return 'No registries yet. Make one with: fy registry create <name>';
  return list.registries.map(renderRegistryBlock).join('\n\n');
}

export function renderRegistryCreated(registry: OwnedRegistry): string {
  return `Created registry ${registry.name} (${registry.id}).`;
}

export function renderRegistryUpdated(registry: OwnedRegistry): string {
  return `Registry ${registry.name} (${registry.id}) is now at revision ${registry.revision}.`;
}

export function renderRegistryDefault(registry: OwnedRegistry): string {
  return `${registry.name} (${registry.id}) is now the default registry.`;
}

export function renderRegistryDeleted(name: string, registryId: string): string {
  return `Deleted registry ${name} (${registryId}).`;
}

/**
 * What an installer would see of the frozen candidate — every file and every command in full, never a
 * count — then the warnings and anything left out, then the digest the publish will be bound to.
 */
export function renderPreview(preview: RegistryItemPreview): string {
  const lines: string[] = [
    `${preview.kind} ${preview.name} · version ${preview.version} · ${preview.size} bytes`,
    `Summary: ${preview.summary}`,
    `Read from: ${preview.location}`,
    '',
  ];
  if (preview.updateNotice !== undefined) lines.unshift(preview.updateNotice, '');
  if (preview.changes !== undefined) lines.push(renderChanges(preview.changes), '');
  lines.push('What an installer would get:');
  for (const entry of preview.review) {
    if (entry.document) {
      lines.push(`${INDENT}${visibleLine(entry.label)}:`, block(entry.text, `${INDENT}${INDENT}`));
    } else {
      lines.push(`${INDENT}${visibleLine(entry.label)}: ${visibleLine(entry.text)}`);
    }
  }
  if (preview.warnings.length > 0) {
    lines.push('', 'Warnings:');
    for (const warning of preview.warnings) lines.push(`${INDENT}- ${warning.text}`);
  }
  if (preview.problems.length > 0) {
    lines.push('', 'Left out of the frozen copy:');
    for (const problem of preview.problems) lines.push(`${INDENT}- ${problem.subject}: ${problem.reason}`);
  }
  lines.push('', `Digest: ${preview.digest}`);
  return visibleText(lines.join('\n'));
}

const DIFF_MARK = { context: ' ', add: '+', remove: '-' } as const;
const CHANGE_MARK = { added: '+', removed: '-', changed: '~' } as const;

function renderChange(change: RegistryChange): string {
  const flag = change.flag === undefined ? '' : ` [${change.flag}]`;
  const deep = `${INDENT}${INDENT}`;
  const head = `${INDENT}${CHANGE_MARK[change.change]} ${change.label}${flag}`;
  if (change.hidden === true)
    return `${head}\n${deep}changed — hidden: this may hold a secret. Open it yourself to compare.`;
  if (!change.document) {
    const lines = [
      ...(change.before === undefined ? [] : [`${deep}was: ${change.before}`]),
      ...(change.after === undefined ? [] : [`${deep}now: ${change.after}`]),
    ];
    return [head, ...lines].join('\n');
  }
  if (change.tooLarge === true)
    return `${head}\n${deep}too large to show line by line: read the whole file in the full review`;
  const hunks = (change.hunks ?? []).flatMap(hunk => [
    `${deep}@@ -${hunk.beforeStart},${hunk.beforeLines} +${hunk.afterStart},${hunk.afterLines} @@`,
    ...hunk.lines.map(line => `${deep}${DIFF_MARK[line.kind]} ${line.text}`),
  ]);
  const whole = change.change === 'removed' ? change.before : change.change === 'added' ? change.after : undefined;
  return [head, ...hunks, ...(whole === undefined ? [] : [block(whole, deep)])].join('\n');
}

/** What a person would read differently in the next version than in the one every installer gets now. */
export function renderChanges(changes: RegistryChanges): string {
  const lines: string[] = ['What changed since the version installers get now:'];
  if (changes.entries.length === 0) lines.push(`${INDENT}nothing a reader would see differently`);
  for (const entry of changes.entries) lines.push(renderChange(entry));
  if (changes.unchanged > 0) lines.push(`${INDENT}${plural(changes.unchanged, 'part')} the same`);
  for (const warning of changes.newWarnings) lines.push(`${INDENT}new warning: ${warning.text}`);
  for (const warning of changes.goneWarnings) lines.push(`${INDENT}no longer warned: ${warning.text}`);
  if (changes.truncated === true) lines.push(`${INDENT}(this list was cut short: it is longer than can be shown)`);
  return visibleText(lines.join('\n'));
}

/** Every version an item has, oldest first, with the one every registry serves marked. */
export function renderVersions(item: OwnedSharedItem): string {
  return [
    `${item.name} (${item.itemId}) · ${plural(item.versions.length, 'version')}`,
    ...item.versions.map(version => {
      const marks = [
        version.version === item.current ? 'current' : '',
        version.retiredAt === undefined ? '' : `retired ${version.retiredAt}`,
      ].filter(mark => mark !== '');
      return `${INDENT}v${version.version} · ${version.publishedAt} · ${version.size} bytes${marks.length === 0 ? '' : ` · ${marks.join(' · ')}`}\n${INDENT}${INDENT}${version.summary}`;
    }),
  ].join('\n');
}

export function renderPublished(published: PublishedRegistryItem): string {
  return `Published ${published.item.name} version ${published.itemVersion} (${published.itemId}); registry revision ${published.revision}.`;
}

export function renderListed(published: PublishedRegistryItem, registryName: string): string {
  return `Added ${published.item.name} version ${published.itemVersion} (${published.itemId}) to ${registryName}; registry revision ${published.revision}.`;
}

export function renderWithdrawn(withdrawn: WithdrawnRegistryItem, name: string): string {
  return `Withdrew ${name} (${withdrawn.itemId}); registry revision ${withdrawn.revision}.`;
}

/** What an export is about to sign: the registry, its publisher name, and every live item by version and digest. */
export function renderSigning(registry: OwnedRegistry, lines: readonly string[]): string {
  return [
    `This will sign ${registry.name} (${registry.id}) at revision ${registry.revision}, published as ${registry.publisherName}:`,
    ...(lines.length === 0 ? [`${INDENT}no items`] : lines.map(line => `${INDENT}${line}`)),
  ].join('\n');
}

export function renderExported(registryName: string, itemCount: number, path: string): string {
  return `Exported ${registryName} (${plural(itemCount, 'item')}) to ${path}.`;
}
