/**
 * WHAT THE STOPPED RECORD KEEPS OF A START THAT FAILED: the sentence whoever asked for it was answered, so the ferret's own page, its Info
 * and `fy status` can say it to everybody who comes later.
 *
 * The record is read by more eyes than the answer was (the list, every device that may see ferrets, other ferrets), so it is the narrower of
 * the two: a sentence that names a secret, a variable of the environment, or a file outside the ferret's own folder is not kept. A fixed one
 * stands in its place that says where the reason can be read: a Resume answers it again, to the one who presses. Pure.
 */
import { START_EXPLAINED_MAX, type StartFailure } from '../../../contract/index.ts';
import type { FirstMessage } from './unsent-first.ts';

export const START_REASON_NOT_KEPT =
  'the reason names a file, a secret or a setting of this computer, so it is not kept here. Resume tries again and shows it';

/** Stands beneath a kept first message whose files could not be taken any more: whoever reads it is told, so none is missing unsaid. */
export const FILES_NOT_KEPT = 'The files that came with it could not be kept: ask for them.';

/**
 * What a ferret's page says of its first message: it was never sent (`messageNotSent`: it was stopped first, its start failed, or a resume went
 * past it), or its sending began and nothing proved that it arrived (`messageUnsure`); and whether the files that came with it are gone.
 * Empty: there is nothing to say, the message was sent or there was none.
 */
export interface FirstMessageKept {
  readonly messageNotSent?: true;
  readonly messageUnsure?: true;
  readonly filesLost?: true;
}

export const firstMessageKept = (first: Pick<FirstMessage, 'prompt' | 'standing'> | undefined): FirstMessageKept => {
  if (first === undefined) return {};
  return {
    ...(first.standing === 'unclaimed' ? { messageNotSent: true as const } : { messageUnsure: true as const }),
    ...(first.prompt.trimEnd().endsWith(FILES_NOT_KEPT) ? { filesLost: true as const } : {}),
  };
};

/** A path from the root, the home or a relative start, at the beginning of a word (an address on the web is held for one as well). */
const PATH = /(?:^|[\s"'`(=:,;<[])(?:~|\.{1,2})?\/[^\s]/u;
/** A name as the environment and the Vault write them (`TEAM_TOKEN`), a value given to one, or a reference to one. */
const VARIABLE = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]*\b|\b[A-Z][A-Z0-9_]*=|\$\{?[A-Za-z_]/u;
const SECRET = /\bsecrets?\b/iu;

/** What may stand behind the folder's name when it is that folder: a path beneath it, or the end of the word. `/work/gardener` is not `/work/garden`. */
const FOLDER_ENDS = /^(?:\/|[\s"'`,;:)\]]|\.(?:\s|$)|$)/u;
const BENEATH = /^\/[^\s"'`]*/u;

/** The sentence without what it says about the ferret's OWN folder, which its record names anyway: that folder and one path beneath it. */
const withoutOwnFolder = (words: string, folder: string | undefined): string => {
  if (folder === undefined || folder === '' || folder === '/') return words;
  return words
    .split(folder)
    .map((part, at) => {
      if (at === 0) return part;
      const beneath = BENEATH.exec(part)?.[0] ?? '';
      const own = FOLDER_ENDS.test(part) && !beneath.split('/').includes('..');
      return own ? part.slice(beneath.length) : `${folder}${part}`;
    })
    .join('');
};

const namesThisComputer = (words: string, folder: string | undefined): boolean => {
  const rest = withoutOwnFolder(words, folder);
  return PATH.test(rest) || VARIABLE.test(rest) || SECRET.test(rest);
};

/** The first of the words, at most `most` long, and never half of a sign that is written in two halves (an emoji). */
const cutTo = (words: string, most: number): string =>
  words
    .slice(0, most)
    .replace(/[\uD800-\uDBFF]$/u, '')
    .trimEnd();

/** The cause's `explained` for this failure, always within its bound; a longer sentence is cut, said by its last character. */
export function startExplanation(
  failure: Pick<StartFailure, 'reason'>,
  folder: string | undefined,
): { readonly explained?: string } {
  const words = failure.reason.trim();
  if (words === '') return {};
  if (namesThisComputer(words, folder)) return { explained: START_REASON_NOT_KEPT };
  return {
    explained: words.length <= START_EXPLAINED_MAX ? words : `${cutTo(words, START_EXPLAINED_MAX - 1)}…`,
  };
}
