import {
  REGISTRY_FIND_NOT_REVIEWABLE,
  type RegistryFindAnswer,
  type RegistryFindItem,
  type RegistryFindList,
  type RegistryFindOpened,
} from '../../../contract/index.ts';

const INDENT = '  ';

const KIND_WORD: Readonly<Record<RegistryFindItem['kind'], string>> = {
  mcp: 'mcp',
  skill: 'skill',
  tool: 'tool',
  plugin: 'plugin',
};

const LIST_WORD: Readonly<Record<RegistryFindItem['list']['type'], string>> = {
  yours: 'your registry',
  joined: 'joined registry',
  public: 'public list',
};

/** The words after a row's name: what a person decides on. */
function status(item: RegistryFindItem): string {
  const parts = [item.signed ? 'signed' : 'not signed by a person'];
  if (item.screens) parts.push('has screens');
  if (item.update) parts.push('update available');
  else if (item.installed) parts.push('downloaded');
  return parts.join(' · ');
}

const nameLine = (item: RegistryFindItem): string =>
  `${item.id}  ${KIND_WORD[item.kind]}  ${item.name}${item.version === undefined ? '' : ` ${item.version}`}`;

/** One line each for a list that is late or failed; a ready list says nothing. */
export function listNotes(lists: readonly RegistryFindList[]): readonly string[] {
  const notes: string[] = [];
  for (const list of lists) {
    if (list.state === 'ready') {
      if (list.note !== undefined) notes.push(`${list.name}: ${list.note}`);
      continue;
    }
    const read = list.readAt === undefined ? 'it has not been read yet' : `last read ${list.readAt}`;
    notes.push(
      list.state === 'late'
        ? `${list.name} is late: ${read}.${list.note === undefined ? '' : ` ${list.note}`}`
        : `${list.name} could not be read: ${read}.${list.note === undefined ? '' : ` ${list.note}`}`,
    );
  }
  return notes;
}

/** One page of rows, then what is late, whether the index is still building, and how to ask for the next page. */
export function renderFindPage(answer: RegistryFindAnswer, nextCommand: (cursor: string) => string): string {
  const blocks = answer.items.map(item =>
    [
      nameLine(item),
      ...(item.summary === undefined ? [] : [`${INDENT}${item.summary}`]),
      `${INDENT}from ${item.list.name} (${LIST_WORD[item.list.type]}) · ${status(item)}`,
    ].join('\n'),
  );
  const tail: string[] = [...listNotes(answer.lists)];
  if (answer.indexing) tail.push('Still indexing: results may be missing. Ask again in a moment.');
  if (answer.next !== undefined) tail.push(`More: ${nextCommand(answer.next)}`);
  if (blocks.length === 0 && !answer.indexing) blocks.push('Nothing found.');
  return [...blocks, ...(tail.length === 0 ? [] : ['', ...tail])].join('\n').trimEnd();
}

export const NOT_REVIEWABLE = REGISTRY_FIND_NOT_REVIEWABLE;

/** A public opening also needs the exact version that its list will read again for review. */
export const isReviewable = (opened: RegistryFindOpened): boolean =>
  opened.open?.sheet === 'shared-item' || (opened.open?.sheet === 'public-item' && opened.item.version !== undefined);

/** An item's page: what it is, who made it, where it is from, and whether it can be opened for review. */
export function renderFindItem(opened: RegistryFindOpened): string {
  const { item } = opened;
  const lines = [
    `${item.name}${item.version === undefined ? '' : ` ${item.version}`} · ${KIND_WORD[item.kind]}`,
    ...(item.summary === undefined ? [] : [`${INDENT}${item.summary}`]),
    `${INDENT}id: ${item.id}`,
    `${INDENT}from: ${item.list.name} (${LIST_WORD[item.list.type]})`,
    `${INDENT}${status(item)}`,
    `${INDENT}${isReviewable(opened) ? 'can be reviewed and downloaded in the app' : NOT_REVIEWABLE}`,
  ];
  return lines.join('\n');
}
