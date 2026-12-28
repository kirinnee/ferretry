/**
 * THE LINKS OF AN ITEM THAT ITS SENTENCES DO NOT HOLD, as one Markdown list. A link belongs into the sentence it explains
 * (`[what it is](address)`); one that was given beside the text stands open under it, with its name, where it goes and what it means,
 * and is never put into a folded place.
 */

/** The tab that carries them on an item raised with `--link`: the page draws it open, an older page draws it as any tab. */
export const LINKS_TAB_NAME = 'Links';

/** A link given beside the text: a label, an address or a reference, and what it is in plain words. */
export interface GivenLink {
  readonly label?: string | undefined;
  readonly target: string;
  readonly meaning?: string | undefined;
}

const oneLine = (text: string): string => text.replaceAll(/\s+/gu, ' ').trim();

/** A label inside `[…]`: its own brackets and backslashes are words, never the end of the link. */
const labelled = (text: string): string => oneLine(text).replaceAll(/[\\[\]]/gu, String.raw`\$&`);

/** An address the page can open. Anything else (a path, `&F12`) is shown as written: a reference becomes a link by itself. */
const isAddress = (target: string): boolean => /^https?:\/\/[^\s<>]+$/iu.test(target);

const lineOf = ({ label, target, meaning }: GivenLink): string => {
  const said = meaning === undefined || meaning.trim() === '' ? '' : `: ${oneLine(meaning)}`;
  const named = label === undefined || label.trim() === '' || label.trim() === target ? undefined : label;
  if (isAddress(target)) return `- [${labelled(named ?? target)}](<${target}>)${said}`;
  return `- ${named === undefined ? '' : `${labelled(named)} · `}${target}${said}`;
};

export const linksText = (links: readonly GivenLink[]): string => links.map(lineOf).join('\n');
