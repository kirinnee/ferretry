/**
 * The two tool calls a delivery between ferrets leaves in a transcript, read for what they ARE.
 *
 *   * THE RECEIVER READING ITS HAND-OFF. A message that travelled as a file reaches the agent as one
 *     line pointing at that file, and the agent's next move is to open it — a `Read` on Claude, a
 *     `cat`/`sed` on Codex. The message row already shows what the file holds, so a successful read of
 *     it is the delivery's own plumbing; only a FAILED one is something the reader needs to see.
 *   * THE SENDER SENDING. A ferret messages another by running the CLI's `send` (or `reply`) verb in
 *     its shell. Shown as a raw tool call that reads as `Bash · fy send tanna "…"`; read here into who
 *     it went to, what it said, and where it got to, so the transcript can show a "Sent to" card.
 *
 * DEGRADE DIRECTION. Anything not recognised stays an ordinary tool call: a send the parser cannot read
 * is shown as the command that ran, never as a card claiming a recipient or a body it did not see.
 */

import type { ToolCall, TranscriptEntry } from './transcript-entries.ts';

/** The command a shell-running tool call ran, for Claude's `Bash` and Codex's exec tools. */
export const shellCommandOf = (call: Pick<ToolCall, 'use'>): string | undefined => {
  const { name, input } = call.use;
  const lower = (name ?? '').toLowerCase();
  const object = input !== null && typeof input === 'object' && !Array.isArray(input) ? input : undefined;
  if (object === undefined) return undefined;
  const fields = object as Record<string, unknown>;
  if (lower === 'bash') return typeof fields['command'] === 'string' ? fields['command'] : undefined;
  if (lower === 'exec_command') return typeof fields['cmd'] === 'string' ? fields['cmd'] : undefined;
  if (lower === 'shell' || lower === 'local_shell') {
    const command = fields['command'];
    if (!Array.isArray(command) || !command.every(part => typeof part === 'string')) return undefined;
    // `["bash", "-lc", "<script>"]` is how Codex runs every script; the script is the command.
    const shells = new Set(['bash', 'sh', 'zsh']);
    if (command.length === 3 && shells.has(command[0] as string) && /^-l?c$/u.test(command[1] as string))
      return command[2] as string;
    return command.join(' ');
  }
  return undefined;
};

/** One shell word as written, and whether any of it was a shell expansion this reader cannot run. */
export interface Word {
  readonly text: string;
  readonly expanded: boolean;
}

/** What ends a simple command, outside quotes. */
const OPERATORS = new Set([';', '&', '|', '\n']);

/**
 * `"$(cat <<'EOF' … EOF)"` — the one expansion agents use to send a long message — replaced by its
 * body. The tag may be quoted or bare; the body is taken verbatim, as a quoted heredoc is.
 */
const HEREDOC_SUBSTITUTION = /\$\(cat <<-?\s*(['"]?)(\w+)\1\n([\s\S]*?)\n\2\n?\s*\)/gu;

const expandHeredocs = (script: string): { readonly script: string; readonly bodies: readonly string[] } => {
  const bodies: string[] = [];
  const replaced = script.replace(HEREDOC_SUBSTITUTION, (_all, _quote, _tag, body: string) => {
    bodies.push(body);
    return `\u0000${bodies.length - 1}\u0000`;
  });
  return { script: replaced, bodies };
};

/** A redirection operator at one spot of the script: where it ends, and what follows it. */
interface Redirection {
  /** The index of the first character after the operator (and after its fd target, for `>&1`). */
  readonly next: number;
  /** The next word is the redirection's target (a file, a here-string, a heredoc tag), not an argument. */
  readonly target: 'none' | 'word' | 'heredoc' | 'heredoc-indented';
}

/** `>&1`, `<&3`, `>&-`, `>&2-`: a duplication names its own target, so no word follows. */
const DUPLICATION = /^&(?:\d+-?|-)/u;

/**
 * The shell redirection starting at `at`, or `undefined` when the character there is not one: `>`,
 * `>>`, `>|`, `>&m`, `<`, `<<`, `<<-`, `<<<`, `<&m`, `<>`, `&>` and `&>>`. Called only outside quotes.
 */
const redirectionAt = (source: string, at: number): Redirection | undefined => {
  const character = source[at];
  if (character === '&') {
    if (source[at + 1] !== '>') return undefined;
    return { next: source[at + 2] === '>' ? at + 3 : at + 2, target: 'word' };
  }
  if (character === '>') {
    const next = at + (source[at + 1] === '>' || source[at + 1] === '|' ? 2 : 1);
    const duplication = DUPLICATION.exec(source.slice(next, next + 24));
    if (duplication !== null) return { next: next + duplication[0].length, target: 'none' };
    return { next: source[next] === '&' ? next + 1 : next, target: 'word' };
  }
  if (character !== '<') return undefined;
  if (source.startsWith('<<<', at)) return { next: at + 3, target: 'word' };
  if (source.startsWith('<<-', at)) return { next: at + 3, target: 'heredoc-indented' };
  if (source.startsWith('<<', at)) return { next: at + 2, target: 'heredoc' };
  const duplication = DUPLICATION.exec(source.slice(at + 1, at + 25));
  if (duplication !== null) return { next: at + 1 + duplication[0].length, target: 'none' };
  return { next: source[at + 1] === '>' ? at + 2 : at + 1, target: 'word' };
};

/** A heredoc whose body starts on the line after the command that opened it. */
interface PendingHeredoc {
  readonly tag: string;
  readonly indented: boolean;
}

/** The index just past the heredoc bodies that start at `from`, one per opened tag in order. */
const skipHeredocBodies = (source: string, from: number, pending: readonly PendingHeredoc[]): number => {
  let position = from;
  for (const { tag, indented } of pending) {
    while (position < source.length) {
      const newline = source.indexOf('\n', position);
      const line = source.slice(position, newline === -1 ? source.length : newline);
      position = newline === -1 ? source.length : newline + 1;
      if ((indented ? line.replace(/^\t+/u, '') : line) === tag) break;
    }
  }
  return position;
};

/**
 * The simple commands of `script`, as POSIX-quoted words. Enough of the shell to read what an agent
 * writes: single and double quotes, backslash escapes, and the heredoc substitution above. Any other
 * `$`/backtick inside a word marks it expanded rather than guessing at its value.
 *
 * REDIRECTIONS ARE NOT ARGUMENTS. `2>&1`, `> /dev/null`, `>>log`, `&>out`, `< in`, `<<< "text"` and a
 * heredoc (`<<EOF … EOF`) are dropped — operator and target both — so `fy send tanna "hi" 2>&1` has the
 * words `fy send tanna hi`. A bare number is a file descriptor only when it touches the operator
 * (`2>`); `fy send tanna 2 > out` keeps its `2`. A comment is dropped too.
 */
export const simpleCommands = (script: string): readonly (readonly Word[])[] => {
  const { script: source, bodies } = expandHeredocs(script);
  const commands: Word[][] = [[]];
  let text = '';
  let expanded = false;
  let open = false;
  let bare = true;
  let redirect: Redirection['target'] = 'none';
  let heredocs: PendingHeredoc[] = [];
  const current = (): Word[] => commands[commands.length - 1] as Word[];
  const end = (): void => {
    if (open) {
      if (redirect === 'none') current().push({ text, expanded });
      else if (redirect !== 'word') heredocs.push({ tag: text, indented: redirect === 'heredoc-indented' });
      redirect = 'none';
    }
    text = '';
    expanded = false;
    open = false;
    bare = true;
  };
  const placeholder = (at: number): number => {
    const close = source.indexOf('\u0000', at + 1);
    text += bodies[Number(source.slice(at + 1, close))] ?? '';
    open = true;
    bare = false;
    return close;
  };
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index] as string;
    const found = redirectionAt(source, index);
    if (character === '\u0000') index = placeholder(index);
    else if (character === "'") {
      const close = source.indexOf("'", index + 1);
      if (close === -1) return [];
      text += source.slice(index + 1, close);
      open = true;
      bare = false;
      index = close;
    } else if (character === '"') {
      open = true;
      bare = false;
      for (index += 1; index < source.length && source[index] !== '"'; index += 1) {
        const inner = source[index] as string;
        if (inner === '\u0000') index = placeholder(index);
        else if (inner === '\\' && /["\\$`]/u.test(source[index + 1] ?? '')) {
          text += source[index + 1];
          index += 1;
        } else {
          if (inner === '$' || inner === '`') expanded = true;
          text += inner;
        }
      }
      if (index >= source.length) return [];
    } else if (character === '\\') {
      if (source[index + 1] !== '\n') text += source[index + 1] ?? '';
      if (source[index + 1] !== '\n') {
        open = true;
        bare = false;
      }
      index += 1;
    } else if (character === ' ' || character === '\t') end();
    else if (character === '#' && !open) {
      // A comment runs to the end of its line, and only a `#` that starts a word starts one (`issue#4` does not).
      const newline = source.indexOf('\n', index);
      index = (newline === -1 ? source.length : newline) - 1;
    } else if (found !== undefined) {
      if (open && bare && /^\d+$/u.test(text)) {
        text = '';
        open = false;
      }
      end();
      redirect = found.target;
      index = found.next - 1;
    } else if (OPERATORS.has(character)) {
      end();
      redirect = 'none';
      commands.push([]);
      if (character === '\n' && heredocs.length > 0) {
        index = skipHeredocBodies(source, index + 1, heredocs) - 1;
        heredocs = [];
      }
    } else {
      if (character === '$' || character === '`') expanded = true;
      text += character;
      open = true;
    }
  }
  end();
  return commands.filter(command => command.length > 0);
};

/** Where a ferret's message to another got to, as the sending side can tell. */
export type SentState = 'sending' | 'delivered' | 'queued' | 'held' | 'failed' | 'replied';

/** A ferret's `send` as the transcript shows it. */
export interface SentMessage {
  /** The ferret it was addressed to: a name or a session id, as typed. */
  readonly to: string;
  /** What it said; `null` when it came from a file or a shell expansion this reader did not run. */
  readonly body: string | null;
  /** The file the message was read from, when it was. */
  readonly messageFile?: string;
  /** The sender parked on an answer (`--ask`). */
  readonly ask: boolean;
  readonly state: SentState;
  /** Why it failed, in the CLI's own words. */
  readonly reason?: string;
  /**
   * Why a held send waits, when the CLI said: an FYI until the receiver's turn ends, or an action batched until a
   * time on the sender's clock (`HH:MM`).
   */
  readonly hold?: { readonly kind: 'fyi' } | { readonly kind: 'batch'; readonly until: string };
  /** The instant (ms) a held send is due at the latest, when the CLI named one and the call says when it ran. */
  readonly dueAt?: number;
}

/** The `send` options that take a value, so the value is not read as the message. */
const VALUE_FLAGS = new Set(['-f', '--file', '--message-file', '--until', '--kind']);

/** How Codex's exec tool says a command failed. */
export const CODEX_EXIT = /Process exited with code (\d+)/u;

const failureReason = (text: string): string => {
  const output = text.split(/\nOutput:\n/u).at(-1) ?? text;
  const line =
    output
      .split('\n')
      .map(part => part.trim())
      .find(part => part !== '') ?? '';
  return line.replace(/^error:\s*/iu, '');
};

/** Every time zone is a whole number of quarter hours from every other, so a clock's place inside one is the same in all. */
const QUARTER_S = 15 * 60;

/**
 * The instant the hold named by `HH:MM:SS` ends. The CLI prints its machine's clock, which is not the reader's, so only the
 * place in the quarter hour is read: the first such instant after the call began. No hold lasts a quarter hour
 * (`QueueCoalesceSettings`: 10 minutes at most).
 */
const dueAtOf = (line: string | undefined, ts: string | undefined): number | undefined => {
  const clock = /\b\d{1,2}:(\d{2}):(\d{2})\b/u.exec(line ?? '');
  const began = Math.floor(Date.parse(ts ?? '') / 1_000);
  if (clock === null || !Number.isFinite(began)) return undefined;
  const place = (Number(clock[1]) * 60 + Number(clock[2])) % QUARTER_S;
  return (began + ((place - (began % QUARTER_S) + QUARTER_S) % QUARTER_S)) * 1_000;
};

const stateOf = (call: Pick<ToolCall, 'result' | 'ts'>): Pick<SentMessage, 'state' | 'reason' | 'hold' | 'dueAt'> => {
  const result = call.result;
  if (result === undefined) return { state: 'sending' };
  const text = result.text ?? '';
  const exit = CODEX_EXIT.exec(text)?.[1];
  if (result.isError === true || (exit !== undefined && exit !== '0'))
    return { state: 'failed', reason: failureReason(text) };
  // `describeDisposition`'s words: everything but a plain delivery is held somewhere first.
  if (/^\s*(?:delivered|revived the session)\b/mu.test(text)) return { state: 'delivered' };
  // `describeHold`'s words: the queue holds it ON PURPOSE (an FYI until the receiver's turn ends, an action for a
  // minute to batch), so it is neither stuck nor typed yet (&B157).
  const dueAt = dueAtOf(/^\s*held\b.*$/mu.exec(text)?.[0], call.ts);
  const due = dueAt === undefined ? {} : { dueAt };
  if (/^\s*held as an FYI\b/mu.test(text)) return { state: 'held', hold: { kind: 'fyi' }, ...due };
  const batch = /^\s*held until (\d{1,2}:\d{2})(?::\d{2})?\b/mu.exec(text)?.[1];
  if (batch !== undefined) return { state: 'held', hold: { kind: 'batch', until: batch }, ...due };
  if (/^\s*held\b/mu.test(text)) return { state: 'held' };
  return { state: 'queued' };
};

/** The binary's own name, or a path ending in it. */
const isClient = (word: string, clientName: string): boolean => word === clientName || word.endsWith(`/${clientName}`);

/**
 * Where the client starts in one simple command, or -1 when the command is not the client's. Only
 * `direnv exec <dir> fy …` may stand in front of it, so a command that merely mentions it is not one.
 */
export const clientAt = (words: readonly Word[], clientName: string): number => {
  const start = words.findIndex(word => isClient(word.text, clientName));
  const launcher = words.slice(0, start).map(word => word.text);
  const launched = start === 0 || (start === 3 && launcher[0] === 'direnv' && launcher[1] === 'exec');
  return start !== -1 && launched ? start : -1;
};

/**
 * The `send` a tool call ran, or `null` when it is any other call.
 *
 * Only a command that IS a send counts: `<client> send <ferret> …` or `<client> reply <ferret> …`,
 * possibly behind `cd …&&` or `direnv exec . `. A command that merely mentions one (`echo "fy send"`)
 * is not one, because its first word is not the client.
 */
export const readSentMessage = (
  call: Pick<ToolCall, 'use' | 'result' | 'ts'>,
  clientName: string,
): SentMessage | null => {
  const script = shellCommandOf(call);
  if (script === undefined || !script.includes(clientName)) return null;
  for (const words of simpleCommands(script)) {
    const start = clientAt(words, clientName);
    if (start === -1) continue;
    const verb = words[start + 1]?.text;
    const to = words[start + 2];
    if ((verb !== 'send' && verb !== 'reply') || to === undefined || to.expanded || to.text.startsWith('-')) continue;
    const parts: string[] = [];
    let expanded = false;
    let ask = false;
    let messageFile: string | undefined;
    const rest = words.slice(start + 3);
    for (let index = 0; index < rest.length; index += 1) {
      const word = rest[index] as Word;
      if (VALUE_FLAGS.has(word.text)) {
        if (word.text === '--message-file') messageFile = rest[index + 1]?.text;
        index += 1;
      } else if (word.text === '--ask') ask = true;
      else if (word.text.startsWith('--')) continue;
      else {
        parts.push(word.text);
        expanded ||= word.expanded;
      }
    }
    const typed = parts.join(' ').trim();
    return {
      to: to.text,
      body: expanded || (typed === '' && messageFile !== undefined) ? null : typed,
      ...(messageFile === undefined ? {} : { messageFile }),
      ask,
      ...stateOf(call),
    };
  }
  return null;
};

/** A command that only reads one file: `cat`, `sed -n`, `head`, `tail`, `nl`. */
const READERS = new Set(['cat', 'sed', 'head', 'tail', 'nl', 'less', 'more', 'bat']);

/**
 * Whether this call is the agent opening the hand-off document at `path` — the delivery's own read.
 *
 * Claude's `Read` names the file; Codex runs a one-command read of it. A command that does anything
 * else (a pipe, a second command, a redirect) is the agent's own work and is not hidden.
 */
export const isHandoffRead = (call: Pick<ToolCall, 'use'>, path: string): boolean => {
  const { name, input } = call.use;
  if ((name ?? '').toLowerCase() === 'read') {
    const fields = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};
    return fields['file_path'] === path || fields['path'] === path;
  }
  const script = shellCommandOf(call);
  if (script === undefined || /[|;&<>]/u.test(script)) return false;
  const commands = simpleCommands(script);
  const all = commands[0];
  if (commands.length !== 1 || all === undefined) return false;
  // `direnv exec <dir>` only loads an environment: the reader is what follows it.
  const words = all[0]?.text === 'direnv' && all[1]?.text === 'exec' ? all.slice(3) : all;
  if (!READERS.has(words[0]?.text ?? '') || words.at(-1)?.text !== path) return false;
  // The pointer must be the ONLY file read: what sits between the reader and it is an option, an option's number, or
  // `sed`'s script — never a second file.
  const between = words.slice(1, -1).map(word => word.text);
  const scriptAt = words[0]?.text === 'sed' ? between.findIndex(text => !text.startsWith('-')) : -1;
  return between.every((text, index) => index === scriptAt || text.startsWith('-') || /^[+-]?\d+$/u.test(text));
};

/** The calls of one tool row, without the hand-off read at `path` unless that read failed. */
const withoutHandoffRead = (calls: readonly ToolCall[], path: string): readonly ToolCall[] =>
  calls.filter(call => !(isHandoffRead(call, path) && call.result?.isError !== true));

/**
 * The transcript with each delivery read for what it is: the receiver's successful read of its own
 * hand-off taken out, and every `send` a ferret ran lifted out of its tool group into a row of its own
 * (`sent`), between the calls that ran before and after it.
 *
 * A hand-off's read is looked for only between that hand-off and the next message on the user channel,
 * and only once — a second read of the same file is the agent's own business. Rows keep their ids: the
 * first piece of a split group keeps the group's, so a re-render never remounts what did not move.
 */
export const projectDeliveries = (
  entries: readonly TranscriptEntry[],
  clientName: string,
): readonly TranscriptEntry[] => {
  const out: TranscriptEntry[] = [];
  let handoffPath: string | undefined;
  for (const entry of entries) {
    if (entry.kind === 'user') handoffPath = entry.handoff?.path;
    if (entry.kind !== 'tool' || entry.tools === undefined) {
      out.push(entry);
      continue;
    }
    let calls = entry.tools;
    if (handoffPath !== undefined) {
      const kept = withoutHandoffRead(calls, handoffPath);
      if (kept.length !== calls.length) handoffPath = undefined;
      calls = kept;
    }
    let run: ToolCall[] = [];
    let first = true;
    const flush = (): void => {
      if (run.length === 0) return;
      const id = first ? entry.id : `${entry.id}:${(run[0] as ToolCall).key}`;
      out.push({ ...entry, id, text: run.length === 1 ? 'ran a tool' : `ran ${run.length} tools`, tools: run });
      first = false;
      run = [];
    };
    for (const call of calls) {
      const sent = readSentMessage(call, clientName);
      if (sent === null) {
        run.push(call);
        continue;
      }
      flush();
      const at = call.ts === undefined ? Number.NaN : Date.parse(call.ts);
      out.push({
        id: `sent:${call.key}`,
        kind: 'tool',
        text: `sent to ${sent.to}`,
        tools: [call],
        sent,
        ...(Number.isFinite(at) ? { at } : {}),
      });
    }
    flush();
  }
  return out;
};

/** Who a user-channel row came from, by every name it can be addressed by. */
const sendersOf = (entry: TranscriptEntry): readonly string[] =>
  [entry.peer?.name, entry.peer?.sessionId, entry.send?.fromName, entry.send?.from].filter(
    (name): name is string => name !== undefined,
  );

/**
 * A sent message the recipient has since answered reads `replied` — the one proof a sender's own
 * transcript holds that the message was READ, not merely delivered.
 *
 * Run after the ledger has chipped each row (`placeLedgerRows`), because a peer message that travelled
 * as a file names its sender only through its delivered send.
 */
export const markReplies = (entries: readonly TranscriptEntry[]): readonly TranscriptEntry[] => {
  const later = new Set<string>();
  const marked: TranscriptEntry[] = [];
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index] as TranscriptEntry;
    if (entry.kind === 'user') for (const name of sendersOf(entry)) later.add(name);
    const sent = entry.sent;
    const answered = sent !== undefined && sent.state !== 'failed' && later.has(sent.to);
    marked.push(answered ? { ...entry, sent: { ...sent, state: 'replied' } } : entry);
  }
  return marked.reverse();
};
