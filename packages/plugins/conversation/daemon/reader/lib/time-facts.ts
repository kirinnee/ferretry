/**
 * THE THREE FACTS THE TIMELINE NEEDS BEYOND TOKENS, read off a transcript. Pure; none of it leaves as text.
 *
 *  - which command a shell call ran, for {@link commandKindOf} (Claude's `command`, Codex's `cmd`, argv, or the `tools.exec_command`
 *    calls inside Codex's code-mode script);
 *  - how a command left running is named and how it ended: the handle in a result, in a poll, and in an end report;
 *  - who wrote a user message.
 *
 * The shapes below are what the harnesses write today (read off real Claude Code and Codex transcripts, and the fixtures here).
 * A shape this does not know simply yields nothing, so the timeline says "end not recorded" and never guesses.
 *
 * The task-id and notification forms are also read by Terminals for its own purposes (`transcript-evidence.ts`); that is
 * another plugin's internals and is not imported, so a change to either wording must be made in both.
 */
import {
  parseAutomaticMessage,
  parseCombinedDelivery,
  parseFerretryNotice,
  parsePeerEnvelope,
} from '@ferretry/core-mailbox/contract';
import type { ContextMessageFrom } from '../../../contract/index.ts';
import type { TranscriptJsonValue } from './transcript/types.ts';

const object = (value: TranscriptJsonValue | undefined): { readonly [key: string]: TranscriptJsonValue } | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as { readonly [key: string]: TranscriptJsonValue })
    : undefined;

/** Tools that run a shell command line, in the spellings Claude Code and Codex use (`exec` is Codex's code mode). */
const SHELL_TOOLS = new Set([
  'bash',
  'shell',
  'exec_command',
  'local_shell',
  'run_shell_command',
  'execute_bash',
  'container.exec',
  'exec',
]);
/** The most characters of a Codex script read for its commands. */
const SCRIPT_MAX = 20_000;

/**
 * The text of a Codex script's command is read from its LITERAL TEXT only; nothing is ever evaluated. What it can be: a
 * double-quoted string (JSON), a single-quoted string, a template, `String.raw`, or a `const` name holding one of those.
 * In a template one plain word stands where each `${...}` stood, so the text around it still reads as a command. What is
 * not read has no kind: a string that is cut off, one that goes on (`"a" + b`), an escape JSON does not know, a name that is not
 * one plain const.
 */
const PLACEHOLDER = '_ph_';
const MAX_NESTING = 16;
const ESCAPES: Readonly<Record<string, string>> = { n: '\n', t: '\t', r: '\r', '\n': '' };

/**
 * Where the bracket that opened just before `at` closes: the index AFTER its closing bracket, counting nested brackets of every
 * kind, strings and templates (to `MAX_NESTING` deep); -1 when it is not matched within the limit.
 */
function skipBracket(text: string, at: number, depth: number): number {
  if (depth > MAX_NESTING) return -1;
  const end = Math.min(text.length, at + SCRIPT_MAX);
  let open = 1;
  for (let i = at; i < end; i += 1) {
    const char = text[i];
    if (char === '{' || char === '(' || char === '[') open += 1;
    else if (char === '}' || char === ')' || char === ']') {
      open -= 1;
      if (open === 0) return i + 1;
    } else if (char === '"' || char === "'") {
      for (i += 1; i < end && text[i] !== char; i += 1) if (text[i] === '\\') i += 1;
    } else if (char === '`') {
      i = skipTemplate(text, i + 1, end, depth + 1);
      if (i < 0) return -1;
    }
  }
  return -1;
}

/** The index of the closing backtick of the template that opened just before `at` (its `${}` skipped), or -1. */
function skipTemplate(text: string, at: number, end: number, depth: number): number {
  for (let i = at; i < end; i += 1) {
    const char = text[i];
    if (char === '\\') i += 1;
    else if (char === '`') return i;
    else if (char === '$' && text[i + 1] === '{') {
      const after = skipBracket(text, i + 2, depth);
      if (after < 0) return -1;
      i = after - 1;
    }
  }
  return -1;
}

/** After a literal only a separator may follow (`,` `}` `;` `)` or the end of the line): else it goes on and is not read. */
const endsThere = (text: string, at: number): boolean => /^[ \t]*(?:[,};)]|\r?\n|$)/u.test(text.slice(at, at + 64));

/** The text of the string, template or `String.raw` template that starts at `at`, or `undefined` (see above). */
function literalAt(text: string, at: number): string | undefined {
  const raw = text.startsWith('String.raw`', at);
  const start = raw ? at + 'String.raw'.length : at;
  const quote = text[start];
  if (quote !== '"' && quote !== "'" && quote !== '`') return undefined;
  const end = Math.min(text.length, start + SCRIPT_MAX);
  let value = '';
  for (let i = start + 1; i < end; i += 1) {
    const char = text[i] as string;
    if (char === '\\') {
      const next = text[i + 1] ?? '';
      // JSON reads its own escapes; a template or single quote reads \n \t \r and a line continuation; raw keeps the backslash.
      value += quote === '"' || raw ? char + next : (ESCAPES[next] ?? next);
      i += 1;
    } else if (char === quote) {
      if (!endsThere(text, i + 1)) return undefined;
      if (quote !== '"') return value;
      try {
        const parsed: unknown = JSON.parse(`"${value}"`);
        return typeof parsed === 'string' ? parsed : undefined;
      } catch {
        return undefined;
      }
    } else if (quote === '`' && !raw && char === '$' && text[i + 1] === '{') {
      const after = skipBracket(text, i + 2, 0);
      if (after < 0) return undefined;
      value += PLACEHOLDER;
      i = after - 1;
    } else value += char;
  }
  return undefined;
}

/**
 * The value of a name used as a command: the `const` literal of this script, only when the name is declared exactly once and is
 * nowhere a parameter or a loop name (a `let`, a second block with its own const, an arrow parameter all leave it without a kind).
 */
function constLiteral(text: string, name: string): string | undefined {
  const declared = [...text.matchAll(new RegExp(`\\b(?:const|let|var)\\s+${name}\\b`, 'gu'))];
  const parameter = new RegExp(
    `\\b${name}\\s*=>|\\([^()]*\\b${name}\\b[^()]*\\)\\s*=>|function\\b[^(]*\\([^)]*\\b${name}\\b`,
    'u',
  );
  const found = declared[0];
  if (declared.length !== 1 || found === undefined || !found[0].startsWith('const') || parameter.test(text))
    return undefined;
  const from = (found.index ?? 0) + found[0].length;
  const equals = /^\s*=\s*/u.exec(text.slice(from, from + 64));
  return equals === null ? undefined : literalAt(text, from + equals[0].length);
}

/** The command lines a Codex code-mode script runs through `tools.exec_command({...cmd...})`. */
function scriptCommands(script: string): string[] {
  const commands: string[] = [];
  const text = script.length > SCRIPT_MAX ? script.slice(0, SCRIPT_MAX) : script;
  // Each name is looked up once per script, however many calls use it: the work stays bounded.
  const looked = new Map<string, string | undefined>();
  const nameValue = (name: string): string | undefined => {
    if (!looked.has(name)) looked.set(name, constLiteral(text, name));
    return looked.get(name);
  };
  for (const found of text.matchAll(/tools\.exec_command\s*\(/gu)) {
    const from = (found.index ?? 0) + found[0].length;
    // The arguments of THIS call only: to its closing bracket, so another call's `cmd` is never read for it.
    const close = skipBracket(text, from, 0);
    if (close < 0) continue;
    const window = text.slice(from, close - 1);
    const key = /(?:^|[{,\s])["']?cmd["']?\s*:\s*/u.exec(window);
    let value: string | undefined;
    if (key !== null) {
      const at = key.index + key[0].length;
      const name = /^[A-Za-z_$][\w$]*(?=\s*[,}])/u.exec(window.slice(at, at + 64))?.[0];
      // A literal, or a name that is a `const` literal of this very script; nothing else has a kind.
      value = name === undefined ? literalAt(window, at) : nameValue(name);
    } else if (/[{,]\s*cmd\s*[,}]/u.test(window)) value = nameValue('cmd');
    if (value !== undefined && value.trim() !== '') commands.push(value);
  }
  return commands;
}

/**
 * The raw command line of a shell call: its `command` or `cmd` string, an argv (`bash -lc <script>` is the script), or the
 * commands of a Codex script. Not yet masked: the caller masks it before anything reads it.
 */
export function shellCommandOf(tool: string, input: TranscriptJsonValue): string | undefined {
  if (!SHELL_TOOLS.has(tool.toLowerCase())) return undefined;
  if (typeof input === 'string') {
    const commands = scriptCommands(input);
    return commands.length === 0 ? undefined : commands.join('\n');
  }
  const fields = object(input);
  if (fields === undefined) return undefined;
  const named = fields.command ?? fields.cmd;
  if (typeof named === 'string') return named;
  if (Array.isArray(named) && named.every(part => typeof part === 'string')) return named.join(' ');
  return undefined;
}

/**
 * A Codex script (a string input of a shell tool) that starts no shell command and polls none: a patch, a file tool, any other
 * tool called from code mode. `command` is absent for it just as for a command nobody could name, so this says which one it is.
 */
export function startsNoCommand(tool: string, input: TranscriptJsonValue): boolean {
  // Empty `scriptCommands` is not enough: it is also empty when a command IS there but its text is no JSON string (a template
  // literal, a variable, {cmd, workdir}). Only a script that never NAMES a shell call anywhere, in the whole input, is one that
  // runs no command.
  return typeof input === 'string' && SHELL_TOOLS.has(tool.toLowerCase()) && !SHELL_CALLS.test(input);
}

/** Whether a script NAMES `exec_command`, whether or not the command it starts can be read. */
export const namesExecCommand = (input: TranscriptJsonValue): boolean =>
  typeof input === 'string' && /\bexec_command\b/u.test(input);

/** The calls through which a script starts or polls a command. */
const SHELL_CALLS = /\b(?:exec_command|write_stdin|wait)\b/u;

const text = (value: TranscriptJsonValue | undefined): string | undefined =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : undefined;

/**
 * Every command a call POLLS, in the order its script names them (a script can poll several), at most {@link MAX_SESSIONS}: Codex
 * `wait` (`cell_id`), `write_stdin` (`session_id`), either of them called from a script, and Claude's `TaskOutput`
 * (`task_id`). The kind is part of the handle so a cell and a session never collide.
 */
export function polledHandles(tool: string, input: TranscriptJsonValue): string[] {
  const name = tool.toLowerCase();
  if (typeof input === 'string') {
    if (name !== 'exec') return [];
    const body = input.slice(0, SCRIPT_MAX);
    const found: { at: number; handle: string }[] = [];
    for (const m of body.matchAll(/tools\.write_stdin\s*\(\s*\{[^}]*?session_id["']?\s*:\s*"?(\d+)/gu))
      found.push({ at: m.index, handle: `session:${m[1] as string}` });
    for (const m of body.matchAll(/tools\.wait\s*\(\s*\{[^}]*?cell_id["']?\s*:\s*"?(\d+)/gu))
      found.push({ at: m.index, handle: `cell:${m[1] as string}` });
    const handles = found.sort((x, y) => x.at - y.at).map(({ handle }) => handle);
    return [...new Set(handles)].slice(0, MAX_SESSIONS);
  }
  const fields = object(input);
  if (fields === undefined) return [];
  const one = (key: string, kind: string): string[] =>
    text(fields[key]) === undefined ? [] : [`${kind}:${String(text(fields[key]))}`];
  if (name === 'wait') return one('cell_id', 'cell');
  if (name === 'write_stdin') return one('session_id', 'session');
  if (name === 'taskoutput') return one('task_id', 'task');
  return [];
}

/** How far into a result the "left running" headline sits (Codex writes it after two header lines). */
const HEAD_CHARS = 600;

/** What a result says about its command being left running: Claude's background task, or Codex's cell or session. */
export function leftRunning(
  result: string,
): { readonly kind: 'background' | 'running'; readonly handle: string } | undefined {
  const head = result.slice(0, HEAD_CHARS);
  const task = /Command running in background with ID: ([A-Za-z0-9_-]{1,64})/u.exec(head)?.[1];
  if (task !== undefined) return { kind: 'background', handle: `task:${task}` };
  const cell = /Script running with cell ID (\d{1,12})/u.exec(head)?.[1];
  if (cell !== undefined) return { kind: 'running', handle: `cell:${cell}` };
  const session = /Process running with session ID (\d{1,12})/u.exec(head)?.[1];
  return session === undefined ? undefined : { kind: 'running', handle: `session:${session}` };
}

/** Whether a result says the command it ran or polled has finished, and whether it failed. */
export function endedBy(result: string): { readonly failed: boolean } | undefined {
  const head = result.slice(0, HEAD_CHARS);
  const exited = /Process exited with code (-?\d+)/u.exec(result.slice(0, HEAD_CHARS * 2))?.[1];
  if (exited !== undefined) return { failed: Number(exited) !== 0 };
  const script = /^Script (completed|failed|terminated)/u.exec(head)?.[1];
  return script === undefined ? undefined : { failed: script !== 'completed' };
}

/** The most records, session handles and levels of nesting read out of one result: a bound, never a guess past it. */
const MAX_RECORDS = 64;
const MAX_SESSIONS = 16;
const MAX_DEPTH = 4;

/** What a Codex code-mode script's result says about the commands it started, from the result's own JSON and nothing else. */
export interface ScriptOutcome {
  /** The session handles of commands still running, first seen first (at most {@link MAX_SESSIONS}). */
  readonly running: readonly string[];
  /** Some command of this result ended with a non-zero exit code. */
  readonly exitFailed: boolean;
  /** Part of the output was not whole JSON (cut short): what else the commands did is not known, so no end is claimed. */
  readonly cut: boolean;
  /** Set only when NOTHING is running and every part of the output was read whole: the commands of this result all ended. */
  readonly ended?: { readonly failed: boolean };
}

const idOf = (value: TranscriptJsonValue | undefined): string | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? String(value)
    : typeof value === 'string' && /^\d{1,12}$/u.test(value)
      ? value
      : undefined;

/**
 * Reads the records of an exec_command / write_stdin result out of parsed JSON: an object that has `chunk_id` or
 * `wall_time_seconds` (the harness's own mark), also inside `{status, value}` (a settled promise) and in arrays. `session_id`
 * and `exit_code` are taken from the SAME record only; the command's own printed text is a string inside `output` and is never
 * looked into.
 */
function collect(
  value: TranscriptJsonValue | undefined,
  depth: number,
  into: { running: string[]; exits: number[]; records: number },
  mapped = false,
): void {
  if (depth > MAX_DEPTH || into.records >= MAX_RECORDS) return;
  if (Array.isArray(value)) {
    for (const item of value) collect(item, depth + 1, into, mapped);
    return;
  }
  const record = object(value);
  if (record === undefined) return;
  if ('chunk_id' in record || 'wall_time_seconds' in record) {
    into.records += 1;
    const exit = record.exit_code;
    if (typeof exit === 'number' && Number.isFinite(exit)) into.exits.push(exit);
    else {
      const session = idOf(record.session_id);
      if (session !== undefined && !into.running.includes(`session:${session}`) && into.running.length < MAX_SESSIONS)
        into.running.push(`session:${session}`);
    }
    return;
  }
  if ('value' in record) collect(record.value, depth + 1, into);
  // A named map {"a": record, "b": record}: one level into an unmarked object's values, no deeper (what a command printed is a string).
  else if (!mapped)
    for (const inner of Object.values(record))
      if (typeof inner === 'object' && inner !== null) collect(inner, depth + 1, into, true);
}

/** The keys the harness writes into a command's record: seen in a part that is no JSON they mean a record that was not read whole. */
const HARNESS_MARKS = /"(?:chunk_id|wall_time_seconds)"\s*:/u;

/** The parts of a result's output, one per `text()` the script called; after the header ("Script completed / Wall time / Output:"). */
function outputParts(content: TranscriptJsonValue | undefined, text: string): string[] | undefined {
  const parts =
    Array.isArray(content) && content.every(part => object(part)?.text !== undefined)
      ? content.map(part => String(object(part)?.text))
      : [text];
  // The header names the outcome; the output starts after its "Output:" line (the same part, or the next ones).
  const joined = parts[0] as string;
  const at = joined.indexOf('Output:');
  if (at < 0) return undefined;
  const rest = joined.slice(at + 'Output:'.length).trim();
  return [...(rest === '' ? [] : [rest]), ...parts.slice(1)];
}

/**
 * What a Codex SCRIPT's result says about the commands it started: which sessions still run (several can), whether any ended
 * with a non-zero exit, and whether all ended. `undefined` when it can say nothing from JSON: a header that is not a completed script's, a
 * result whose output is plain text (it stays "ended" by its header), or JSON holding no record of ours. A part that looks like
 * JSON but is not whole (cut short) makes the end unknown: never `ended`, only what is known to run.
 */
export function scriptOutcome(
  content: TranscriptJsonValue | undefined,
  text: string | undefined,
): ScriptOutcome | undefined {
  if (text === undefined || !/^Script completed/u.test(text.slice(0, HEAD_CHARS))) return undefined;
  const parts = outputParts(content, text);
  if (parts === undefined) return undefined;
  const into = { running: [] as string[], exits: [] as number[], records: 0 };
  let whole = true;
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
      // Not JSON, yet the harness's own keys stand in it (a script printed a label before the record): a record we cannot read
      // whole, so no end is claimed, and nothing is read out of its text.
      if (HARNESS_MARKS.test(trimmed)) whole = false;
      continue;
    }
    try {
      collect(JSON.parse(trimmed) as TranscriptJsonValue, 0, into);
    } catch {
      // Plain text that merely starts with a bracket is no cut record: only the harness's own keys make it one.
      if (HARNESS_MARKS.test(trimmed)) whole = false;
    }
  }
  if (into.records === 0 && whole) return undefined;
  const exitFailed = into.exits.some(code => code !== 0);
  return {
    running: into.running,
    exitFailed,
    cut: !whole,
    ...(whole && into.running.length === 0 && into.records > 0 ? { ended: { failed: exitFailed } } : {}),
  };
}

/** How many characters of a message are read for an end report; the report's tags sit at its top. */
const REPORT_CHARS = 4_000;

/** A message that reports a background command ended (Claude's `<task-notification>`): the raw handle and whether it failed. */
export function endReport(message: string): { readonly handle: string; readonly failed: boolean } | undefined {
  const head = message.slice(0, REPORT_CHARS);
  const body = /<task-notification>([\s\S]*?)(?:<\/task-notification>|$)/u.exec(head)?.[1];
  if (body === undefined) return undefined;
  const id = /<task-id>([A-Za-z0-9_-]{1,64})<\/task-id>/u.exec(body)?.[1];
  if (id === undefined) return undefined;
  const status = /<status>([a-z_]+)<\/status>/u.exec(body)?.[1];
  const code = /\(exit code (-?\d+)\)/u.exec(body)?.[1];
  return { handle: `task:${id}`, failed: status !== 'completed' || (code !== undefined && Number(code) !== 0) };
}

/**
 * Who wrote a user message. The harness's own record decides first (`harness`: it wrote the text itself, or it is a Ferretry
 * notice, or a script's message that nobody typed). A banner of Ferretry's own then says `ferret`. WHAT REMAINS A GUESS: Claude records a message pushed through
 * Ferretry's channel with a channel origin, but the daemon also types a short message straight into an idle agent, which the
 * harness records as an ordinary prompt — so a banner is accepted as a ferret's wherever it comes from, and a person who
 * types one is read as a ferret. Only ever drawn as "waiting for another ferret", never as authority.
 */
export function messageFrom(message: { readonly text: string; readonly harness: boolean }): ContextMessageFrom {
  if (message.harness) return 'harness';
  if (parseFerretryNotice(message.text) !== null) return 'harness';
  if (parseAutomaticMessage(message.text.trimStart()) !== undefined) return 'harness';
  if (parsePeerEnvelope(message.text) !== null || parseCombinedDelivery(message.text) !== null) return 'ferret';
  return 'person';
}
