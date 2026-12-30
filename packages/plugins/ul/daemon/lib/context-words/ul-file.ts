import { readConfigText } from '@ferretry/std/yaml';
import { CONTEXT_WORD_LIMITS, type ContextWord } from './limits.ts';

/** What reading one `UL.yaml` gave: the words that hold, and one plain line when a whole file was set aside. */
type UlFileRead = {
  /** The file's own `namespace:` line: only a name to say where the words come from; `undefined` when it holds none. */
  readonly namespace?: string;
  readonly words: readonly ContextWord[];
  /** Set only when the whole file gave nothing because of what it is; never an error. */
  readonly line?: string;
};

/**
 * Things that must never become a shown word. A file that holds one is read as
 * a whole-file "no words": the people who wrote it did not mean it to be shown.
 */
const SECRET_SHAPES: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{20,}/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  /\b(?:password|passwd|secret|api[_-]?key|token)\s*[:=]\s*\S{8,}/i,
];

/** Entry states that mean "do not show this word": the spec lets a word be retired. */
const SHOWN_STATUS = new Set(['active']);

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

const clip = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;

/** One entry, or `undefined` when its form is not one this reader knows: that word alone is left out. */
const readEntry = (term: unknown, entry: unknown, from: string): ContextWord | undefined => {
  if (typeof term !== 'string' || !isRecord(entry)) return undefined;
  const name = oneLine(term);
  if (name === '' || name.length > CONTEXT_WORD_LIMITS.term) return undefined;
  if (typeof entry.desc !== 'string' || oneLine(entry.desc) === '') return undefined;
  if (entry.status !== undefined && !(typeof entry.status === 'string' && SHOWN_STATUS.has(entry.status)))
    return undefined;
  if (entry.aliases !== undefined && !Array.isArray(entry.aliases)) return undefined;
  const aliases: string[] = [];
  for (const alias of entry.aliases ?? []) {
    if (typeof alias !== 'string') return undefined;
    const clean = oneLine(alias);
    if (clean !== '' && clean.length <= CONTEXT_WORD_LIMITS.term && clean.toLowerCase() !== name.toLowerCase()) {
      aliases.push(clean);
    }
  }
  return {
    term: name,
    ...(aliases.length === 0 ? {} : { aliases: aliases.slice(0, CONTEXT_WORD_LIMITS.aliasesPerWord) }),
    meaning: clip(oneLine(entry.desc), CONTEXT_WORD_LIMITS.meaning),
    from,
  };
};

const none = (line: string): UlFileRead => ({ words: [], line });

/** The name a file gives its namespace: one plain line, bounded; anything else is no name. */
const namespaceOf = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const name = oneLine(value);
  return name === '' || name.length > CONTEXT_WORD_LIMITS.namespace ? undefined : name;
};

/**
 * Reads the text of one `UL.yaml` into words. Pure: the caller read the file
 * (and only if it may), this decides what holds. A broken, too large, too tangled
 * (aliases that fold out without end, a flood of directives, a tag it cannot use) or secret-looking file gives no words and one plain line; one entry of a form
 * not known is left out and the rest hold. Never throws.
 */
export function readUlFile(text: string, from: string): UlFileRead {
  if (new TextEncoder().encode(text).length > CONTEXT_WORD_LIMITS.fileBytes) {
    return none('This project’s word list is too large to read, so its words are not shown.');
  }
  if (SECRET_SHAPES.some(shape => shape.test(text))) {
    return none('This project’s word list looks like it holds a secret, so its words are not shown.');
  }
  // The one bounded reader: the same size cap, a budget for aliases, no YAML 1.1 tags, a limit on % lines and on nesting, and a
  // duplicate key refused, whatever the file holds. The file is a person's text, so it is never parsed any other way.
  const read = readConfigText(text, CONTEXT_WORD_LIMITS.fileBytes);
  if (!read.ok) return none('This project’s word list could not be read, so its words are not shown.');
  const document = read.read.value;
  if (!isRecord(document) || !isRecord(document.language)) return none('This project’s word list has no words in it.');
  const words: ContextWord[] = [];
  for (const [term, entry] of Object.entries(document.language)) {
    const word = readEntry(term, entry, from);
    if (word !== undefined) words.push(word);
    if (words.length >= CONTEXT_WORD_LIMITS.perFile) break;
  }
  const namespace = namespaceOf(document.namespace);
  return { ...(namespace === undefined ? {} : { namespace }), words };
}
