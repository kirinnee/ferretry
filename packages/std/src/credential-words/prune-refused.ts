/**
 * Leaving out ONLY what a write rule refuses, for an import: a person's settings or an MCP server held one value (a
 * `Bash(curl -H "Authorization: Bearer …")` entry that Claude Code wrote by itself when they pressed "always allow", a key in
 * an argument) and the write refuses the whole file for it. The import judges first, drops that one entry or setting with a
 * note, and brings the rest. Answers the PLACE and the NAME beside the value, never the value.
 */
import { findKeysBesideWords } from './key-beside-word-write.ts';
import { findFlagSecrets, findRawSecrets } from './write-rule.ts';

/** What was left out: where it sat (`permissions.allow, entry 7`) and the NAME beside the value when a rule knows it. */
export interface LeftOut {
  readonly place: string;
  readonly name?: string;
}

/** Whether a value written under `key` is refused by a write rule (the three the kernel's write asks), and the name beside it. */
export function refusedAt(key: string, value: unknown): { readonly name?: string } | undefined {
  const document = { [key]: value };
  const [beside] = findKeysBesideWords(document);
  if (beside !== undefined) return { name: beside.name };
  return findFlagSecrets(document).length > 0 || findRawSecrets(document).length > 0 ? {} : undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** A name of a map entry as it may be SAID: never the key itself, when the key is the name (`{"sk-…": "x"}`). */
const said = (name: string): string => (refusedAt('name', name) === undefined ? name : 'an entry');

/** One value: kept as it is, kept without some of its parts, or gone (`undefined`). */
function prune(key: string, value: unknown, place: string, left: LeftOut[]): unknown {
  if (Array.isArray(value)) {
    const whole = refusedAt(key, value);
    if (whole === undefined) return value;
    // Only the refused entries go (never the deny list around them); an array refused only as a whole goes whole.
    const entries: LeftOut[] = [];
    const kept = value.filter((entry: unknown, index) => {
      const refused = refusedAt(key, entry);
      if (refused !== undefined) entries.push({ place: `${place}, entry ${String(index + 1)}`, ...refused });
      return refused === undefined;
    });
    // Nothing refused alone, or what is kept is still refused together (a flag and its value in two entries): the list goes whole.
    if (kept.length === value.length || refusedAt(key, kept) !== undefined) {
      left.push({ place, ...whole });
      return undefined;
    }
    left.push(...entries);
    return kept;
  }
  if (isRecord(value)) {
    if (refusedAt(key, value) === undefined) return value;
    const entries = Object.entries(value).flatMap(([name, item]) => {
      const pruned = prune(name, item, `${place}.${said(name)}`, left);
      return pruned === undefined ? [] : [[name, pruned] as const];
    });
    return Object.fromEntries(entries);
  }
  const refused = refusedAt(key, value);
  if (refused === undefined) return value;
  left.push({ place, ...refused });
  return undefined;
}

/**
 * The settings with every refused value taken out of its own place and nothing else: an entry of a list, a key of a map, a
 * top-level setting. Returns what was left out, in order, so the import can say each once.
 */
export function pruneRefused(settings: Readonly<Record<string, unknown>>): {
  readonly kept: Record<string, unknown>;
  readonly left: readonly LeftOut[];
} {
  const left: LeftOut[] = [];
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(settings)) {
    const pruned = prune(key, value, said(key), left);
    if (pruned !== undefined) kept[key] = pruned;
  }
  return { kept, left };
}
