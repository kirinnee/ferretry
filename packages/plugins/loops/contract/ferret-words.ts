/**
 * How a ferret is named to a person or to a lead in a sentence: by its call name, and when no name is known by its id in backticks.
 * Never a bare id (an id is not a word anybody can read or say), and never the machinery's own words ("transcript", "background reader").
 */
export const ferretWho = (name: string | undefined, id: string): string =>
  name !== undefined && name.trim() !== '' ? name.trim() : `\`${id}\``;

/** "peggie", "peggie and nova", "peggie, nova and kit". */
export const nameList = (whos: readonly string[]): string =>
  whos.length <= 1 ? (whos[0] ?? '') : `${whos.slice(0, -1).join(', ')} and ${whos[whos.length - 1] ?? ''}`;

/** The plain words for "Usage has not read these ferrets' spend yet": never "transcript", "reader" or "membership". What comes next is said by `moneyNextWords`. */
export const spendNotReadWords = (whos: readonly string[]): string =>
  `We do not know yet what ${nameList(whos)} ${whos.length > 1 ? 'have' : 'has'} spent.`;

/** A ferret that LEFT without a figure is never read again: no "yet", and never "we check again". */
export const spendNeverReadWords = (whos: readonly string[]): string =>
  `We could not find out what ${nameList(whos)} spent before ${whos.length > 1 ? 'they' : 'it'} ended.`;

/** On the card of its own run: taking it out helps at once, the night helps by itself. */
export const takeOutWords = (whos: readonly string[]): string =>
  `Take ${nameList(whos)} out of this run to go on now. Otherwise this task can start new ferrets again after midnight.`;

/** A ferret whose own RECORD cannot be read: nobody can say that it has ended, and neither the price list nor its transcript helps. */
export const recordUnreadWords = (whos: readonly string[]): string =>
  `We could not read ${nameList(whos)}, so ${whos.length > 1 ? 'they' : 'it'} may still be running.`;
export const cannotEndNextWords = (count: number): string =>
  `Take ${count > 1 ? 'them' : 'it'} out of this run to go on.`;
/** Ferretry asks a ferret to end by its record; one that cannot be read is not ended. Item, card and message to the lead say this sentence. */
export const cannotEndWords = (ferrets: readonly { readonly id: string; readonly name?: string }[]): string => {
  const whos = ferrets.map(({ id, name }) => {
    const who = ferretWho(name, id);
    return who === `\`${id}\`` ? who : `${who} (\`${id}\`)`;
  });
  const many = whos.length > 1;
  return `We could not end ${nameList(whos)}: ${many ? 'their records' : 'its record'} cannot be read. ${many ? 'They' : 'It'} may still run and spend. ${cannotEndNextWords(whos.length)}`;
};

/** The five-minute stop for ferrets that are not read yet. */
export const spendStopWords = (whos: readonly string[]): string =>
  `Stopped: for five minutes we could not find out what ${nameList(whos)} ${whos.length > 1 ? 'have' : 'has'} spent.`;

/** A sentence that names a ferret must not carry a bare id (`name-0123abcd`): this is what the row looks for. */
export const BARE_FERRET_ID = /(?<!`)\b[a-z0-9]{6,12}-[0-9a-f]{8}\b(?!`)/u;
