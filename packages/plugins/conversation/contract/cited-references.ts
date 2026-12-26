import { DURIAN_FENCE, durianFences } from './durian-fences.ts';

/**
 * WHEN A `references` FENCE IS A LIST OF REFERENCES: only when it reads as one AND the same text cites one of its ids (`[@smith2020]`).
 * A message with no such pair keeps its fence as code and its `[@…]` as words, so nothing written before means something new.
 *
 * {@link readReferenceList} is also the only YAML reader Durian is given in a message (`app/hypermedia/durian.ts`), so what is judged here
 * and what is drawn are read by the same lines. It reads one shape, a list of flat `key: value` entries, once from start to end, and
 * throws on anything else: a list it cannot read is shown as the code it is.
 */

/** A list longer than this stays code: far above a message's, and under the caps the list is then read with. */
const MAX_LIST_CHARS = 24_000;
/** Durian's own cap for text nobody reviewed (`referencesEntries`). */
const MAX_ENTRIES = 100;

/**
 * The YAML caps a message is read with, above Durian's for text nobody reviewed. The one YAML text of a message is its references list,
 * which {@link readReferenceList} reads in one pass, and Durian reads it twice; the smaller caps are sized for a parser whose work grows
 * faster than the text. The app and `fy render check` use the same ones, so a list one of them draws is no error to the other.
 */
export const REFERENCE_LIST_LIMITS = {
  maxYamlChars: 64_000,
  maxPageYamlChars: 128_000,
  maxYamlNodes: 20_000,
  maxPageYamlNodes: 40_000,
} as const;

type Entry = Record<string, string>;

const refuse = (line: number): never => {
  throw new Error(`line ${String(line + 1)} is not a "key: value" of a reference`);
};

function scalar(written: string, line: number): string {
  const text = written.trim();
  const quote = text[0];
  if (quote === "'") {
    if (text.length < 2 || !text.endsWith("'")) return refuse(line);
    const inner = text.slice(1, -1);
    return inner.replaceAll("''", '').includes("'") ? refuse(line) : inner.replaceAll("''", "'");
  }
  if (quote === '"') {
    const read: unknown = JSON.parse(text);
    return typeof read === 'string' ? read : refuse(line);
  }
  if (quote !== undefined && '[{|>&*!%@`'.includes(quote)) return refuse(line);
  const comment = text.indexOf(' #');
  return (comment < 0 ? text : text.slice(0, comment)).trimEnd();
}

/** The entries of a references list. Throws when the text is anything but a list of flat entries. */
export function readReferenceList(text: string): readonly Entry[] {
  const entries: Entry[] = [];
  let indent = 0;
  const lines = text.split('\n');
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] ?? '';
    const words = line.trim();
    if (words === '' || words.startsWith('#')) continue;
    const start = line.length - line.trimStart().length;
    const opens = words.startsWith('- ');
    const pair = opens ? words.slice(2).trim() : words;
    const colon = pair.indexOf(':');
    const key = pair.slice(0, Math.max(0, colon));
    if (!/^[a-z]+$/iu.test(key) || !/^(?:\s|$)/u.test(pair.slice(colon + 1))) refuse(at);
    if (opens) {
      if (entries.length > 0 && start !== indent) refuse(at);
      indent = start;
      entries.push(Object.create(null) as Entry);
    } else if (entries.length === 0 || start <= indent) refuse(at);
    const entry = entries.at(-1) as Entry;
    if (key in entry) refuse(at);
    entry[key] = scalar(pair.slice(colon + 1), at);
  }
  return entries;
}

/** The ids of a list, or none when it is not one: every entry needs its id. */
function idsOf(body: string): ReadonlySet<string> {
  if (body.length > MAX_LIST_CHARS) return new Set();
  try {
    const entries = readReferenceList(body);
    const ids = entries.map(entry => entry.id ?? '');
    return entries.length > MAX_ENTRIES || ids.includes('') ? new Set() : new Set(ids);
  } catch {
    return new Set();
  }
}

/** The opening line of the one `references` fence of `lines` that is drawn as a list, or `undefined`: the first that is cited. */
export function citedReferencesFence(lines: readonly string[]): number | undefined {
  const fences = durianFences(lines);
  const lists = fences.filter(
    ({ open, close }) => close !== null && DURIAN_FENCE.exec(lines[open] ?? '')?.[3] === 'references',
  );
  if (lists.length === 0) return undefined;
  const cited = new Set<string>();
  let next = 0;
  for (let at = 0; at < lines.length; at++) {
    const fence = fences[next];
    if (fence?.open === at) {
      next++;
      at = fence.close ?? lines.length;
      continue;
    }
    for (const [, group = ''] of (lines[at] ?? '').matchAll(/\[@([^\][\n]{1,400})\]/gu))
      for (const cite of group.split(';')) cited.add((cite.split(',')[0] ?? '').trim().replace(/^@/u, ''));
  }
  return lists.find(({ open, close }) => {
    const ids = idsOf(lines.slice(open + 1, close ?? undefined).join('\n'));
    return [...cited].some(id => ids.has(id));
  })?.open;
}
