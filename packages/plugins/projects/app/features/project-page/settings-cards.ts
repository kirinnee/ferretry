/**
 * THE SIX SETTINGS CARDS, titles and targets in ONE small list, so a rename or a new target (the "Merging" card is to become "On
 * GitHub" and open another page) is a change here and nowhere else. `open`: `editor` = the editor that exists today opens behind the
 * card; `screen` = the link goes to a screen (the project's settings, the machine's ferret limits).
 */
export type CardId = 'folder' | 'repositories' | 'account' | 'merging' | 'news' | 'limits';

export interface CardSpec {
  readonly id: CardId;
  readonly title: string;
  readonly link: string;
  readonly open: 'editor' | 'screen';
}

export const SETTINGS_CARDS: readonly CardSpec[] = [
  { id: 'folder', title: 'Folder', link: 'Open settings', open: 'screen' },
  { id: 'repositories', title: 'Repositories', link: 'Change', open: 'editor' },
  { id: 'account', title: 'GitHub account', link: 'Change', open: 'editor' },
  { id: 'merging', title: 'Merging', link: 'Read', open: 'editor' },
  { id: 'news', title: 'News on your phone', link: 'Choose', open: 'editor' },
  { id: 'limits', title: 'Ferret limits', link: 'Open', open: 'screen' },
];

export const cardSpec = (id: CardId): CardSpec => SETTINGS_CARDS.find(card => card.id === id) as CardSpec;
