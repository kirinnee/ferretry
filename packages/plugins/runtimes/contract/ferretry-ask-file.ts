/**
 * How the questions of Ferretry Free and Ferretry Strict are met, AS THE FILE THAT HOLDS IT SAYS IT: `permissions` in
 * `harness-ferretry.yaml` (docs/ferretry-harness.md; the harness reads it at every question). One word for both, or a word
 * for each. Runtimes holds no copy: the Agents tab reads and writes that file through the kernel's config routes, as TEXT, so
 * the owner's comments and key order stay. The harness's own `askModeOf` is the owner of what a file means; a row in the
 * command line's tests holds the two together.
 */

import { readConfigText, setConfigKey } from '@ferretry/std/yaml';

export const FERRETRY_ASK_FILE = 'harness-ferretry.yaml';
/** The plugin that declares the file, as the kernel's config-changed frame names it. */
export const FERRETRY_ASK_PLUGIN = 'ferretry-harness';

export const FERRETRY_ASK_WAYS = ['ask', 'auto', 'allow-once'] as const;
export type FerretryAsk = (typeof FERRETRY_ASK_WAYS)[number];
export const FERRETRY_AGENTS = ['free', 'strict'] as const;
export type FerretryAgent = (typeof FERRETRY_AGENTS)[number];
export type FerretryAsks = Readonly<Record<FerretryAgent, FerretryAsk>>;

const UNSAID: FerretryAsks = { free: 'allow-once', strict: 'auto' };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isAsk = (value: unknown): value is FerretryAsk => FERRETRY_ASK_WAYS.some(way => way === value);

/** The words the file itself gives, by agent; `null` when it does not parse or says something else. */
function saidOf(text: string): Partial<Record<FerretryAgent, FerretryAsk>> | null {
  const read = readConfigText(text);
  if (!read.ok) return null;
  const { value } = read.read;
  if (value === null || value === undefined) return {};
  if (!isRecord(value)) return null;
  const said = value.permissions;
  if (said === undefined || said === 'default') return {};
  if (isAsk(said)) return { free: said, strict: said };
  if (!isRecord(said)) return null;
  const words: Partial<Record<FerretryAgent, FerretryAsk>> = {};
  for (const [name, word] of Object.entries(said)) {
    const agent = FERRETRY_AGENTS.find(known => known === name);
    if (agent === undefined || !isAsk(word)) return null;
    words[agent] = word;
  }
  return words;
}

/** What the file means for each of the two; `null` when it cannot be read. */
export function ferretryAsksOf(text: string): FerretryAsks | null {
  const said = saidOf(text);
  return said === null ? null : { ...UNSAID, ...said };
}

/** The file with the word for ONE of the two set and the other's meaning untouched, or `null` when it cannot be edited. */
export function withFerretryAsk(text: string, agent: FerretryAgent, way: FerretryAsk): string | null {
  const said = saidOf(text);
  if (said === null) return null;
  if ({ ...UNSAID, ...said }[agent] === way) return text;
  try {
    return setConfigKey(text, 'permissions', { ...said, [agent]: way });
  } catch {
    return null;
  }
}
