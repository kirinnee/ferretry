/**
 * Which tool kinds ask the person first, and how an ask is spelled for the runner (`session/request_permission`). The runner
 * answers by its own launch mode (`allow-once` picks the one-time allow; `ask` shows the person), so the agent asks for every
 * kind that can change something and leaves reading and searching alone.
 */
import type { ToolKind } from '../../contract/index.ts';

const ASKS: ReadonlySet<ToolKind> = new Set<ToolKind>(['edit', 'delete', 'move', 'execute', 'fetch']);

export function needsAsk(kind: ToolKind): boolean {
  return ASKS.has(kind);
}

/**
 * The client's words by which a ferret says how its own work stands or waits for a helper. Nothing else is here on purpose: `send`
 * can make another agent run a command and `agenda` can attach a file, so both stay a person's to allow.
 */
const OWN_WORDS: ReadonlySet<string> = new Set(['signal done', 'signal help', 'signal waiting', 'signal working']);
/** The options that only describe the ferret's own signal or wait. Not here, so asked: another `--session`, `--as-owner`, a file. */
const OWN_OPTION = /^--(?:json|timeout|interval|keep|until|on|peer|for|why)(?:=|$)/u;
/** One word: safe characters, or one whole run of single quotes, or of double quotes in which the shell expands nothing. */
const WORD = /([A-Za-z0-9_./:@%+=,-]+)|'([^']*)'|"((?:[^"\\$`]|\\["\\$`])*)"/uy;

/** The line without the blanks bash itself drops at its ends; `trim` drops more, and bash would run what is left as a second command. */
function withoutEnds(line: string): string {
  const blank = (at: number): boolean => line[at] === ' ' || line[at] === '\t' || line[at] === '\n';
  let from = 0;
  let to = line.length;
  while (from < to && blank(from)) from += 1;
  while (to > from && blank(to - 1)) to -= 1;
  return line.slice(from, to);
}

/** The words of one plain command; `undefined` when the line is anything more (a second command, an expansion, a redirection). */
function plainWords(line: string): readonly string[] | undefined {
  const words: string[] = [];
  for (let at = 0; ; ) {
    WORD.lastIndex = at;
    const word = WORD.exec(line);
    if (word === null) return undefined;
    words.push(word[1] ?? word[2] ?? word[3] ?? '');
    at += word[0].length;
    if (at === line.length) return words;
    const gap = at;
    while (line[at] === ' ' || line[at] === '\t') at += 1;
    if (at === gap) return undefined;
  }
}

/**
 * Whether a shell call is nothing but the ferret speaking for itself (`<client> signal done "…"`, `<client> wait <id>`): one plain
 * command, no second one, no expansion, no redirection. Such a call is never asked: a person who is not there would hold up the
 * very sentence that says the work is finished. Whatever cannot be read as exactly that is asked, as before.
 */
export function speaksForItself(client: string | undefined, name: string, input: unknown): boolean {
  if (client === undefined || name !== 'bash') return false;
  const command = (input as { command?: unknown } | null | undefined)?.command;
  if (typeof command !== 'string') return false;
  // The client reads EVERY word that starts with a dash as an option, whatever else is in it; so does this.
  const [program, verb, kind, ...rest] = plainWords(withoutEnds(command)) ?? [];
  if (program !== client || (verb !== 'wait' && !OWN_WORDS.has(`${verb} ${kind}`))) return false;
  return [kind ?? '', ...rest].every(word => !word.startsWith('-') || OWN_OPTION.test(word));
}

const ALLOW_ONCE = 'allow_once';
const REJECT_ONCE = 'reject_once';

/** One-time options only: this agent never asks for "always", so a runner cannot be tricked into remembering one. */
export const PERMISSION_OPTIONS = [
  { optionId: ALLOW_ONCE, name: 'Allow once', kind: 'allow_once' },
  { optionId: REJECT_ONCE, name: 'Reject', kind: 'reject_once' },
] as const;

/** True only for an explicit selection of the allow option. Everything else (reject, cancelled, anything odd) is a no. */
export function allowed(result: unknown): boolean {
  const outcome = (result as { outcome?: { outcome?: unknown; optionId?: unknown } } | null | undefined)?.outcome;
  return outcome?.outcome === 'selected' && outcome.optionId === ALLOW_ONCE;
}

/** A short line for a tool row: the tool and the most telling thing about its input (a command, a path), bounded. */
export function titleOf(name: string, input: unknown): string {
  const record = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
  for (const key of ['description', 'command', 'path', 'filePath', 'file_path', 'pattern', 'url']) {
    const value = record[key];
    if (typeof value === 'string' && value.trim() !== '') {
      const line = value.trim().split('\n')[0] as string;
      return `${name}: ${line.length > 120 ? `${line.slice(0, 117)}...` : line}`;
    }
  }
  return name;
}
