import { refusedTextLine } from '@ferretry/std/credential-words';
import { configTextTooLarge, readConfigText } from '@ferretry/std/yaml';
import { CONTEXT_LIMITS, type ContextUse, type ProjectContext } from '../../contract/index.ts';
import { CONTEXTS_FILE } from './places.ts';

/** What reading one contexts file gave. `notes` are plain lines for the ferret: what was left out and why, never a value of the file but a context's own name. */
export interface ContextsRead {
  readonly contexts: readonly ProjectContext[];
  readonly notes: readonly string[];
}

/** The most notes said one by one; the rest are counted. */
const NOTES = 5;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** One plain line, or nothing when it is not text, is empty or is longer than `max`. */
const lineOf = (value: unknown, max: number): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const line = value.replace(/[\s\p{Cc}]+/gu, ' ').trim();
  return line === '' || line.length > max ? undefined : line;
};

/** A folder from the project down, without its slashes; `undefined` for one that is absolute or leaves the project. */
const folderOf = (value: unknown): string | undefined => {
  const line = lineOf(value, CONTEXT_LIMITS.folder);
  if (line === undefined || line.startsWith('/') || line.startsWith('~') || line.includes('\\')) return undefined;
  const parts = line.split('/').filter(part => part !== '' && part !== '.');
  return parts.length === 0 || parts.includes('..') ? undefined : parts.join('/');
};

const listOf = (value: unknown): readonly unknown[] | undefined =>
  value === undefined ? [] : Array.isArray(value) ? value : undefined;

const key = (name: string): string => name.toLowerCase();

/** One `uses` entry: `{ for, through }`, or only the sentence it is for. */
const namedUse = (context: string, value: unknown): ContextUse => {
  const reason = lineOf(isRecord(value) ? value.for : value, CONTEXT_LIMITS.sentence);
  const through = lineOf(isRecord(value) ? value.through : undefined, CONTEXT_LIMITS.sentence);
  return { context, ...(reason === undefined ? {} : { for: reason }), ...(through === undefined ? {} : { through }) };
};

const none = (why: string): ContextsRead => ({
  contexts: [],
  notes: [`This project’s ${CONTEXTS_FILE} ${why}, so no context is known here.`],
});

/**
 * Reads the text of a project's contexts file. Pure and never throws: a file that is broken, too large or looks as if it holds a secret
 * gives no context and one plain line; a context that says too little is left out, and the others hold.
 */
export function readContextsFile(text: string): ContextsRead {
  if (configTextTooLarge(text, CONTEXT_LIMITS.fileBytes)) return none('is too large to read');
  const read = readConfigText(text);
  if (!read.ok) return none('cannot be read as YAML');
  if (refusedTextLine(text) !== undefined) return none('looks as if it holds a secret');
  const document = read.read.value;
  if (!isRecord(document) || !isRecord(document.contexts)) return none('has no `contexts:` in it');

  const notes: string[] = [];
  /** Whose a folder is: the first context that names it. */
  const owner = new Map<string, string>();
  const found = new Map<
    string,
    { readonly entry: Readonly<Record<string, unknown>>; readonly context: ProjectContext }
  >();
  for (const [rawName, entry] of Object.entries(document.contexts)) {
    const name = lineOf(rawName, CONTEXT_LIMITS.name);
    if (name === undefined) {
      notes.push(`A context’s name is empty or longer than ${CONTEXT_LIMITS.name} letters, so it is left out.`);
      continue;
    }
    if (found.has(key(name))) {
      notes.push(`${name} stands twice, so only the first one counts.`);
      continue;
    }
    if (found.size === CONTEXT_LIMITS.contexts) {
      notes.push(`Only the first ${CONTEXT_LIMITS.contexts} contexts are read.`);
      break;
    }
    const desc = isRecord(entry) ? lineOf(entry.desc, CONTEXT_LIMITS.sentence) : undefined;
    if (!isRecord(entry) || desc === undefined) {
      notes.push(`${name} has no \`desc\` of one sentence, so it is left out.`);
      continue;
    }
    const written = listOf(entry.folders);
    const folders = [...new Set((written ?? []).flatMap(folder => folderOf(folder) ?? []))];
    if (written === undefined || folders.length < new Set(written).size || folders.length > CONTEXT_LIMITS.folders)
      notes.push(
        `Not every folder of ${name} counts: a list of at most ${CONTEXT_LIMITS.folders}, each inside the project.`,
      );
    const own = folders.slice(0, CONTEXT_LIMITS.folders).filter(folder => {
      const first = owner.get(folder);
      if (first === undefined) owner.set(folder, name);
      else notes.push(`${folder} stands in ${first} and in ${name}, so it belongs to ${first}.`);
      return first === undefined;
    });
    found.set(key(name), { entry, context: { name, desc, folders: own, uses: [] } });
  }

  const contexts = [...found.values()].map(({ entry, context }) => {
    const uses: ContextUse[] = [];
    if (entry.uses !== undefined && !isRecord(entry.uses))
      notes.push(`\`uses\` of ${context.name} names no context, so it is left out.`);
    for (const [target, value] of Object.entries(isRecord(entry.uses) ? entry.uses : {})) {
      const other = found.get(key(target.trim()))?.context.name;
      if (other === undefined || other === context.name)
        notes.push(`${context.name} uses a context that is not in the file, so that use is left out.`);
      else if (uses.length === CONTEXT_LIMITS.uses) {
        notes.push(`Only the first ${CONTEXT_LIMITS.uses} uses of ${context.name} are read.`);
        break;
      } else uses.push(namedUse(other, value));
    }
    return { ...context, uses };
  });
  const more = notes.length - NOTES;
  return { contexts, notes: more <= 0 ? notes : [...notes.slice(0, NOTES), `And ${more} more like these.`] };
}
