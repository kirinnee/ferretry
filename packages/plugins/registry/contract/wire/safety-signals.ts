/**
 * Safety signals on an install review (RG-15): how old an item is and whether it must wait, whether its
 * name is a near-miss of something already here, and whether a skill's text tells a ferret to run things.
 *
 * Every function is pure and total, and none reaches a network: the daemon and the app read the same
 * words, so the screen and the refusal can never disagree. A signal is a WARNING, never proof — a
 * look-alike or a young item may be perfectly fine, and a clean item is not thereby safe.
 */

// ── Age, and the wait ────────────────────────────────────────────────────────────────────────────

/** How long a public item waits after it is published before it can be installed without an explicit yes. */
export const NEW_PUBLIC_ITEM_WAIT_DAYS = 3;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
export const NEW_PUBLIC_ITEM_WAIT_MS = NEW_PUBLIC_ITEM_WAIT_DAYS * DAY_MS;

const count = (n: number, unit: string): string => `${n} ${unit}${n === 1 ? '' : 's'}`;

/** A span as a person says it: "5 minutes", "2 hours", "3 days", "2 months". Rounds down; never below one unit. */
export function spanWords(ms: number): string {
  const span = Math.max(0, ms);
  if (span < HOUR_MS) return count(Math.max(1, Math.floor(span / 60_000)), 'minute');
  if (span < DAY_MS) return count(Math.floor(span / HOUR_MS), 'hour');
  const days = Math.floor(span / DAY_MS);
  if (days < 60) return count(days, 'day');
  if (days < 730) return count(Math.floor(days / 30), 'month');
  return count(Math.floor(days / 365), 'year');
}

const instant = (value: string): number => Date.parse(value);

/** "Published 2 days ago". A date that has not happened yet (a clock a little off) reads as just now. */
export function ageWords(publishedAt: string, now: number): string {
  const age = now - instant(publishedAt);
  return age < 60_000 ? 'Published just now' : `Published ${spanWords(age)} ago`;
}

/** Published under {@link NEW_PUBLIC_ITEM_WAIT_DAYS} days ago: the age line turns yellow and, for a public item, it waits. */
export const isBrandNew = (publishedAt: string, now: number): boolean =>
  now - instant(publishedAt) < NEW_PUBLIC_ITEM_WAIT_MS;

/**
 * Where an item came from, for the one rule that depends on it. Only a `public` item waits: one reached through the
 * public door as a list, a marketplace site or a signed export. A `direct` one-item address (a GitHub folder, a bare
 * SKILL.md), a joined `registry` and a private `link` stay outside the wait.
 */
export type AgeSource = 'registry' | 'link' | 'public' | 'direct';

/** What a screen says when no trusted source dated the item. */
export const AGE_UNKNOWN = 'Age unknown';

/**
 * When a waiting item opens, or `undefined` when it does not wait (any source but public, or old enough). A public item
 * with NO trusted date is treated as published when this daemon FIRST saw it (`firstSeenAt`, epoch ms), or just now when
 * it has not seen it before: a missing date is never an old one, but the wait still ends. A date the source vouches for
 * always wins over the first look.
 */
export function waitFor(
  source: AgeSource,
  publishedAt: string | undefined,
  now: number,
  firstSeenAt?: number,
): string | undefined {
  if (source !== 'public') return undefined;
  const start = publishedAt === undefined ? Math.min(firstSeenAt ?? now, now) : instant(publishedAt);
  const opens = start + NEW_PUBLIC_ITEM_WAIT_MS;
  return opens > now ? new Date(opens).toISOString() : undefined;
}

/** "Opens in 2 days" for the install button while an item waits. */
export const opensWords = (opensAt: string, now: number): string => `Opens in ${spanWords(instant(opensAt) - now)}`;

/** Whether a wait is still running at `now`: the daemon's check at apply. */
export const stillWaiting = (opensAt: string | undefined, now: number): boolean =>
  opensAt !== undefined && instant(opensAt) > now;

/** The warning sentence for an item under the wait. */
export const brandNewWords = (publishedAt: string, now: number, waits: boolean): string =>
  `${ageWords(publishedAt, now)}. New items have had little time for anyone to notice a problem.${waits ? ` Public items wait ${NEW_PUBLIC_ITEM_WAIT_DAYS} days unless you choose Download now.` : ''}`;

/** The warning sentence for an item whose age no trusted source gives. */
export const unknownAgeWords = (waits: boolean): string =>
  waits
    ? `${AGE_UNKNOWN}. This source does not say when it was published, so it is treated as new. Public items wait ${NEW_PUBLIC_ITEM_WAIT_DAYS} days unless you choose Download now.`
    : `${AGE_UNKNOWN}. This source does not say when it was published.`;

// ── Look-alike names ─────────────────────────────────────────────────────────────────────────────

/** Kinds that a name is compared within. */
type LookAlikeKind = 'skill' | 'mcp' | 'tool' | 'plugin' | 'artifact';

/** Something to compare against. `origin` says who published it, so the same item is not its own look-alike. */
export interface KnownItem {
  readonly kind: LookAlikeKind;
  readonly name: string;
  /** A stable string for who it comes from (a publisher id, or a public source key). Left out when unknown. */
  readonly origin?: string;
}

export interface LookAlike {
  /** The name it looks like. */
  readonly name: string;
  readonly why: 'installed' | 'same-name-other-publisher' | 'well-known';
  /** The sentence the review shows. */
  readonly text: string;
}

/** Names people already know, per kind. A near-miss of one is the usual shape of a trick. */
const WELL_KNOWN_NAMES: Readonly<Record<LookAlikeKind, readonly string[]>> = {
  mcp: [
    'github',
    'gitlab',
    'filesystem',
    'fetch',
    'memory',
    'playwright',
    'puppeteer',
    'slack',
    'postgres',
    'sqlite',
    'sentry',
    'stripe',
    'notion',
    'linear',
    'figma',
    'context7',
    'brave-search',
    'google-drive',
    'google-maps',
    'sequential-thinking',
    'cloudflare',
    'supabase',
    'atlassian',
    'asana',
    'zapier',
    'puppeteer',
  ],
  skill: [
    'pdf',
    'docx',
    'xlsx',
    'pptx',
    'skill-creator',
    'mcp-builder',
    'webapp-testing',
    'frontend-design',
    'brand-guidelines',
    'canvas-design',
    'algorithmic-art',
    'theme-factory',
    'doc-coauthoring',
  ],
  tool: [],
  plugin: [],
  artifact: [],
};

/** A letter a digit or symbol is often swapped for: `g1thub`, `sl4ck`, `n0tion`. */
const LOOKS_LIKE: Readonly<Record<string, string>> = {
  '0': 'o',
  '1': 'l',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '8': 'b',
  '@': 'a',
  $: 's',
};

/** Lower case with every separator gone: `Brave_Search`, `brave-search` and `brave search` are one shape. */
const shape = (name: string): string => name.toLowerCase().replace(/[\s._\-/:]+/gu, '');

/** The shape after reading each digit as the letter it imitates. `i` and `l` are one letter here too. */
const spelled = (name: string): string =>
  [...shape(name)]
    .map(char => LOOKS_LIKE[char] ?? char)
    .join('')
    .replace(/i/gu, 'l');

/** Edit distance where swapping two neighbours counts as ONE edit (optimal string alignment). */
export function editDistance(left: string, right: string): number {
  const rows = left.length + 1;
  const cols = right.length + 1;
  const table: number[][] = Array.from({ length: rows }, (_, row) =>
    Array.from({ length: cols }, (_, col) => (row === 0 ? col : col === 0 ? row : 0)),
  );
  const at = (row: number, col: number): number => table[row]?.[col] ?? 0;
  for (let row = 1; row < rows; row += 1) {
    for (let col = 1; col < cols; col += 1) {
      const same = left[row - 1] === right[col - 1] ? 0 : 1;
      let best = Math.min(at(row - 1, col) + 1, at(row, col - 1) + 1, at(row - 1, col - 1) + same);
      if (row > 1 && col > 1 && left[row - 1] === right[col - 2] && left[row - 2] === right[col - 1])
        best = Math.min(best, at(row - 2, col - 2) + 1);
      (table[row] as number[])[col] = best;
    }
  }
  return at(rows - 1, cols - 1);
}

/**
 * How many edits still count as "looks like". Short names are everywhere (`git`, `gif`), so one edit needs 4+
 * letters and two edits need 7+.
 */
const allowedEdits = (shorter: number): number => (shorter >= 7 ? 2 : shorter >= 4 ? 1 : 0);

/** Endings that name a flavour of the same thing: `postgres` and `postgresql` are two names for one product, not a trick. */
const COMMON_SUFFIXES: readonly string[] = ['sql', 'ql', 'db', 'mcp', 'server', 'js', 'ts', 'py', 'api', 'cli'];

/** Whether one shape is the other plus a common ending. */
const onlyAddsSuffix = (a: string, b: string): boolean => {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 2 && long.startsWith(short) && COMMON_SUFFIXES.includes(long.slice(short.length));
};

/** Whether two DIFFERENT names are a near-miss of one another. */
export function nearMiss(left: string, right: string): boolean {
  if (left === right) return false;
  const a = shape(left);
  const b = shape(right);
  if (a === b) return true; // only a separator or the case differs
  if (onlyAddsSuffix(a, b)) return false;
  const x = spelled(left);
  const y = spelled(right);
  if (x === y) return true; // a digit or symbol for a letter
  const shorter = Math.min(a.length, b.length);
  return (
    editDistance(a, b) <= allowedEdits(shorter) || editDistance(x, y) <= allowedEdits(Math.min(x.length, y.length))
  );
}

const installedText = (name: string): string => `Looks like ${name}, which you already have.`;

/**
 * Every name this one could be mistaken for: a near-miss of something of the SAME kind already installed here, the
 * same name from a different publisher, or a near-miss of a well-known name. The item itself (same name and origin) is
 * never its own look-alike. Installed matches come first, then the closest.
 */
export function lookAlikes(
  candidate: KnownItem,
  installed: readonly KnownItem[],
  wellKnown: readonly string[] = WELL_KNOWN_NAMES[candidate.kind],
): readonly LookAlike[] {
  const found = new Map<string, LookAlike & { readonly distance: number }>();
  const add = (entry: LookAlike, distance: number): void => {
    if (!found.has(entry.name)) found.set(entry.name, { ...entry, distance });
  };
  for (const item of installed) {
    if (item.kind !== candidate.kind) continue;
    if (item.name === candidate.name) {
      // The same name: an update when the origin is the same, a clash of publishers when it is not.
      if (item.origin !== undefined && candidate.origin !== undefined && item.origin !== candidate.origin)
        add(
          {
            name: item.name,
            why: 'same-name-other-publisher',
            text: `Another publisher’s ${item.name} is already installed here. This one has the same name.`,
          },
          0,
        );
      continue;
    }
    if (nearMiss(candidate.name, item.name))
      add(
        { name: item.name, why: 'installed', text: installedText(item.name) },
        editDistance(shape(candidate.name), shape(item.name)),
      );
  }
  for (const name of wellKnown) {
    if (name === candidate.name || candidate.name.toLowerCase() === name) continue;
    if (nearMiss(candidate.name, name))
      add(
        { name, why: 'well-known', text: `Looks like ${name}, a well-known name.` },
        10 + editDistance(shape(candidate.name), shape(name)),
      );
  }
  return [...found.values()]
    .toSorted((left, right) => left.distance - right.distance || (left.name < right.name ? -1 : 1))
    .map(({ distance: _distance, ...entry }) => entry);
}

// ── A skill's text tells a ferret to run things ──────────────────────────────────────────────────

/** What a skill's text asks of a ferret, and in which files. */
export interface TellsToRun {
  /** Files whose text asks for commands to be run. */
  readonly runs: readonly string[];
  /** Files whose text asks for the web to be reached. */
  readonly web: readonly string[];
}

const SHELL_FENCE =
  /^[ \t]*(?:```|~~~)[ \t]*(?:sh|bash|zsh|fish|shell|console|shell-session|sh-session|powershell|ps1|pwsh|cmd|bat)\b/imu;
const PROMPT_LINE = /^[ \t]*(?:\$|#!)[ \t]+\S/mu;
const RUN_VERB = /\b(?:run|runs|running|execute|executes|executing|invoke|launch)\b/iu;
const COMMAND_WORDS =
  /\b(?:sudo|fy|fyd|curl|wget|npm|npx|pnpm|bunx?|yarn|pip3?|pipx|uvx?|brew|apt(?:-get)?|git|docker|podman|kubectl|chmod|rm|bash|zsh|sh|python3?|node|deno|make|cargo|go)\b/iu;
const TELLS_COMMAND =
  /\b(?:run|runs|execute|executes|invoke)\b[^.\n`]{0,40}\b(?:commands?|scripts?|shell|terminal|bash|the following)\b/iu;
const INLINE_CODE_AFTER_VERB = /\b(?:run|execute|invoke)\b[^\n`]{0,24}`[^`\n]+`/iu;
const ALLOWED_TOOLS = /^allowed-tools:[^\n]*\b(?:Bash|WebFetch|WebSearch)\b/imu;
const WEB_TOOL = /\b(?:WebFetch|WebSearch|web[ _-]?fetch|web[ _-]?search)\b/iu;
const FETCH_CMD = /\b(?:curl|wget)\b/iu;
const WEB_VERB_URL =
  /\b(?:fetch|fetches|download|downloads|browse|visit|open|request|requests|call|post|get|read|load|pull|clone|scrape)\b[^\n]{0,60}\bhttps?:\/\//iu;

const asksToRun = (text: string): boolean => {
  if (SHELL_FENCE.test(text) || PROMPT_LINE.test(text) || ALLOWED_TOOLS.test(text) || TELLS_COMMAND.test(text))
    return true;
  // "Run `npm install`": a verb, then a command in backticks that starts with a program.
  return text
    .split('\n')
    .some(
      line =>
        RUN_VERB.test(line) && INLINE_CODE_AFTER_VERB.test(line) && COMMAND_WORDS.test(line.slice(line.indexOf('`'))),
    );
};

/**
 * What a ban covers: "Never use curl", "do not fetch https://…" bans the rest of that sentence, up to a turn like ", but"
 * or ", instead", or a coordinated request with its own verb (", and visit https://…"). "Without …" is an introductory phrase: it covers only itself, up to the comma, so the request that
 * follows ("Without signing in, visit https://…") is still read.
 */
const NEGATED_SPAN =
  /\b(?:never|do not|don['’]t|must not|should not|shouldn['’]t|cannot|can['’]t|avoid)\b(?:(?!,\s*(?:(?:but|instead|then|otherwise)\b|and\s+(?:then\s+)?(?:please\s+)?(?:visit|fetch|download|browse|open|request|call|post|get|read|load|pull|clone|scrape|use|run)\b))[^.\n;])*|\bwithout\b[^.,:\n;]*/giu;

const asksForWeb = (text: string): boolean => {
  const asked = text.replace(NEGATED_SPAN, '');
  return (
    WEB_TOOL.test(asked) ||
    FETCH_CMD.test(asked) ||
    WEB_VERB_URL.test(asked) ||
    /^allowed-tools:[^\n]*\bWeb(?:Fetch|Search)\b/imu.test(asked)
  );
};

/**
 * Whether a skill's own text asks a ferret to run commands or reach the web. Scripts are not read here (a carried
 * script already has its own warning); everything else is. A guess made from words, so a warning and never a verdict:
 * text can ask for it in a way this misses, and a mention can be harmless.
 */
export function tellsToRun(
  files: readonly { readonly path: string; readonly content: string }[],
  isScript: (file: { readonly path: string; readonly content: string }) => boolean,
): TellsToRun {
  const text = files.filter(file => !isScript(file));
  return {
    runs: text.filter(file => asksToRun(file.content)).map(file => file.path),
    web: text.filter(file => asksForWeb(file.content)).map(file => file.path),
  };
}

/** The warning sentence, or `undefined` when the text asks for neither. */
export function tellsToRunWords(found: TellsToRun): string | undefined {
  const paths = [...new Set([...found.runs, ...found.web])];
  if (paths.length === 0) return undefined;
  const what =
    found.runs.length > 0 && found.web.length > 0
      ? 'run commands and reach the web'
      : found.runs.length > 0
        ? 'run commands'
        : 'reach the web';
  return `This skill’s text asks a ferret to ${what}: ${paths.join(', ')}. A ferret follows what a skill says, so read it before installing.`;
}
