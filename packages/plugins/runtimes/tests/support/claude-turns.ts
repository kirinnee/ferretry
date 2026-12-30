/**
 * TEST-ONLY stand-in for the `claude` TUI that lives through whole TURNS, as far as the daemon can see one. Never a real account.
 *
 * `fake-claude-tui.sh` (Logins) types an answer and runs none of its hooks, so a turn never ends for the daemon. This one does
 * what Claude Code 2.1.353 does around a turn, and nothing more:
 *   - it runs the command hooks of the settings file its launch names (`--settings`), each through `/bin/sh` with Claude's JSON on
 *     stdin: `SessionStart` once, `UserPromptSubmit` when a message arrives, `Stop` when a turn ends, with the two lists
 *     (`background_tasks`, `session_crons`) the daemon reads there;
 *   - it shows a working line above its box while a turn runs, and the box alone (`> `) when it is over: the daemon types to a ferret at work only
 *     where it sees a box;
 *   - what is typed stands in its box until a key sends it, a pasted text of several lines as one message (`typed-box.ts`), and is drawn again
 *     with every new screen;
 *   - a message sent to it while a turn runs is taken in at that turn's next step: the command's result is written, then the message as the
 *     attachment Claude writes (`queued_command`), then the model is asked again. A turn with no further step leaves it to a turn of its own.
 *     Measured on 2.1.353, for a message sent with Enter; that Ctrl+X Ctrl+S also cuts a turn that only talks is not played here. Whether `UserPromptSubmit` runs for such a message is not, so it is not run;
 *   - it writes both sides into the transcript at the path of this launch, a command it runs as a tool call before and its result after;
 *   - work it left in the background starts a turn of its own when it ends. No `UserPromptSubmit` is run for that turn: nobody
 *     submitted anything (what the real one does there is not measured).
 *
 * A test may also ask for a RESTLESS start (`GET http://127.0.0.1:<port>/restless`): from the first letter typed on, its prompt moves up and down
 * for a second and a half or until its first turn is drawn, as a program does that is still drawing its first screen (Codex 0.170 draws its prompt again a row lower).
 *
 * A test may also give the numbers of the login (`limits` in an answer): after that turn it runs the status line its settings name with them, as
 * Claude does. It names the login it is on by the sign-in folder it was launched with (`store`).
 *
 * What it says and runs is decided by the test: `POST http://127.0.0.1:<port>/` with the messages so far. Arguments: the port, then
 * Claude's own.
 */
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { type Act, ClaudeActs, LIMIT_WORDS, limitRecord, QUESTIONS } from './claude-acts.ts';
import { ASK_FOR_PASTE_MARKS, TypedBox } from './typed-box.ts';

/** Words that end the turn; `writes` (the scripted Codex alone): line by line, and whether the last one was still taken. */
interface Say {
  readonly say: string;
  readonly writes?: { readonly everyMs: number; readonly over: (whole: boolean) => void };
}
/** What the test's model answers: words that end the turn, a command to run first, or another thing Claude does (`claude-acts.ts`). */
export type Reply = (Say | { readonly run: string; readonly background?: boolean } | Act) & {
  readonly limits?: Limits;
};
/** `rate_limits` as Claude hands them to a status line: percent used, and the reset in epoch seconds. */
export type Limits = Readonly<Record<string, { readonly used_percentage: number; readonly resets_at: number }>>;
interface Hook {
  readonly matcher?: string;
  readonly hooks: readonly { readonly command: string }[];
}

const [port = '0', ...args] = process.argv.slice(2);
const after = (flag: string): string | undefined => {
  const at = args.lastIndexOf(flag);
  return at === -1 ? undefined : args[at + 1];
};
const session = after('--session-id') ?? after('--resume') ?? '';
/** Every answer names its model beside what it spent, as Claude's do: what a ferret started without one runs on is read there. */
const model = after('--model') ?? 'claude-opus-5-5';
const settingsFile = after('--settings');
const settings = (settingsFile === undefined ? {} : JSON.parse(await readFile(settingsFile, 'utf8'))) as {
  hooks?: Record<string, readonly Hook[]>;
  statusLine?: { readonly command?: string };
};
const config = process.env.CLAUDE_CONFIG_DIR ?? path.join(process.env.HOME ?? '', '.claude');
const folder = path.join(config, 'projects', process.cwd().replaceAll(/[^A-Za-z0-9]/gu, '-'));
const transcript = path.join(folder, `${session}.jsonl`);
await mkdir(folder, { recursive: true });

const messages: string[] = [];
const background = new Set<string>();
let last: string | null = null;

const acts = new ClaudeActs();
/** One line of the transcript. New at every start too, as Claude's are: a record whose uuid came before proves nothing about a later message. */
async function write(row: Readonly<Record<string, unknown>>): Promise<void> {
  const uuid = crypto.randomUUID();
  const line = { uuid, parentUuid: last, sessionId: session, timestamp: new Date().toISOString(), ...row };
  last = uuid;
  await appendFile(transcript, `${JSON.stringify(line)}\n`);
}

async function record(
  role: 'user' | 'assistant',
  content: readonly unknown[],
  stop = 'end_turn',
  about: Readonly<Record<string, unknown>> = {},
): Promise<void> {
  const message = {
    role,
    content,
    ...(role === 'assistant' ? { model, stop_reason: stop, usage: { input_tokens: 10, output_tokens: 1 } } : {}),
  };
  await write({ type: role, message, ...about });
}

/** What was typed and sent, or told by the tool itself, and is in no turn yet. */
interface Waiting {
  readonly message: string;
  readonly submitted: boolean;
  readonly typedAt: string;
}
const waiting: Waiting[] = [];

/** Takes into the running turn what was sent to it meanwhile; whether there was anything. */
async function takeIn(): Promise<boolean> {
  const sent = waiting.filter(each => each.submitted);
  for (const each of sent) {
    waiting.splice(waiting.indexOf(each), 1);
    messages.push(each.message);
    const origin = { kind: 'human' };
    const attachment = { type: 'queued_command', prompt: each.message, commandMode: 'prompt', origin };
    await write({ type: 'attachment', attachment: { ...attachment, timestamp: each.typedAt } });
  }
  return sent.length > 0;
}

/** Runs the command hooks of one event as Claude does: the JSON on stdin, and the turn waits for each to exit. */
async function runHooks(event: string, about: Record<string, unknown>, source?: string): Promise<void> {
  const input = JSON.stringify({ hook_event_name: event, session_id: session, transcript_path: transcript, ...about });
  for (const group of settings.hooks?.[event] ?? []) {
    if (group.matcher !== undefined && group.matcher !== source) continue;
    for (const hook of group.hooks)
      await Bun.spawn(['/bin/sh', '-c', hook.command], {
        stdin: new Blob([input]),
        stdout: 'ignore',
        stderr: 'ignore',
      }).exited;
  }
}

/** Runs the status line of the settings with the login's numbers on stdin, as Claude does after an answer. */
async function tellLimits(limits: Limits | undefined): Promise<void> {
  const command = settings.statusLine?.command;
  if (limits === undefined || command === undefined) return;
  await Bun.spawn(['/bin/sh', '-c', command], {
    stdin: new Blob([JSON.stringify({ session_id: session, rate_limits: limits })]),
    stdout: 'ignore',
    stderr: 'ignore',
  }).exited;
}

/** Whether the first screen still moves ({@link moves}). The next whole draw ends it: moving on would push that draw off the screen. */
let moving = false;
let screen = '';
const draw = (text: string): void => {
  moving = false;
  screen = text;
  process.stdout.write(`\u001B[2J\u001B[H${text}${box.drawn()}`);
};
const box: TypedBox = new TypedBox(
  text => process.stdout.write(text),
  () => draw(screen),
  message => next(message, true),
);

async function turn(message: string, submitted: boolean): Promise<void> {
  messages.push(message);
  await record('user', [{ type: 'text', text: message }]);
  if (submitted) await runHooks('UserPromptSubmit', { prompt: message });
  draw('✻ Working… (1s · esc to interrupt)\n\n> ');
  let said = '';
  for (let called = false; said === ''; ) {
    const answer = await fetch(`http://127.0.0.1:${port}/`, {
      method: 'POST',
      body: JSON.stringify({
        messages,
        called,
        store: process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR ?? '',
        ferret: process.env.FY_SESSION_ID ?? '',
      }),
      timeout: false,
    } as RequestInit);
    const reply = (await answer.json()) as Reply;
    await tellLimits(reply.limits);
    if ('say' in reply) said = reply.say;
    else if ('act' in reply) {
      if (reply.act === 'job') acts.job(reply.command);
      else if (reply.act === 'tools') await acts.tools(reply.through);
      else if (reply.act === 'call') await acts.call(reply.tool, reply.with);
      else {
        // The login is full: the turn is cut, no `Stop` is run, and the prompt is back below the words.
        await record('assistant', [], 'stop_sequence', limitRecord(reply.resetsAt));
        draw(`● ${LIMIT_WORDS}\n\n${reply.asks === undefined ? '> ' : QUESTIONS[reply.asks].join('\n')}`);
        return;
      }
    } else if (reply.background === true) leave(reply.run);
    else {
      const id = `toolu_${crypto.randomUUID().replaceAll('-', '')}`;
      await record('assistant', [{ type: 'tool_use', id, name: 'Bash', input: { command: reply.run } }], 'tool_use');
      const code = await Bun.spawn(['/bin/sh', '-c', reply.run], { stdout: 'ignore', stderr: 'ignore' }).exited;
      await record('user', [
        { type: 'tool_result', tool_use_id: id, content: `exit ${String(code)}`, is_error: code !== 0 },
      ]);
    }
    // A message that came in is the newest thing said: no call was made since.
    if (said === '') called = !(await takeIn());
  }
  await record('assistant', [{ type: 'text', text: said }]);
  await runHooks('Stop', {
    stop_hook_active: false,
    last_assistant_message: said,
    background_tasks: [...background].map(command => ({ type: 'shell', status: 'running', command })),
    session_crons: [],
  });
  draw(`● ${said}\n\n> `);
}

/** One turn at a time: what the turn before it did not take in at a step has a turn of its own. */
let queue: Promise<void> = Promise.resolve();
const next = (message: string, submitted: boolean): void => {
  const told: Waiting = { message, submitted, typedAt: new Date().toISOString() };
  waiting.push(told);
  queue = queue.then(async () => {
    const at = waiting.indexOf(told);
    if (at === -1) return;
    waiting.splice(at, 1);
    await turn(message, submitted);
  });
};

function leave(command: string): void {
  background.add(command);
  void Bun.spawn(['/bin/sh', '-c', command], { stdout: 'ignore', stderr: 'ignore' }).exited.then(() => {
    background.delete(command);
    next('<task-notification>the background command ended</task-notification>', false);
  });
}

// Every key is heard at once and shown by this program itself, as Claude does: the daemon looks for its words in the box before it presses a
// key that sends. It sends to a busy pane with Ctrl+X Ctrl+S; on a plain terminal Ctrl+S stops all output (`-ixon`: not here).
await Bun.spawn(['stty', '-ixon', '-icanon', '-echo'], { stdin: 'inherit' }).exited;
const asksRestless = await fetch(`http://127.0.0.1:${port}/restless`).catch(() => undefined);
let restless = asksRestless?.ok === true && (await asksRestless.text()) === 'yes';

/** Rows come in at the top and go again, one at a time: what is typed stays where it is on its own row, and that row moves. */
async function moves(): Promise<void> {
  const until = Date.now() + 1_500;
  moving = true;
  for (let step = 0; moving && (Date.now() < until || step % 20 !== 0); step += 1) {
    const down = step % 20 < 10;
    process.stdout.write(`\u001B7\u001B[H\u001B[${down ? 'L' : 'M'}\u001B8\u001B[${down ? 'B' : 'A'}`);
    // As fast as a timer goes: two looks a few milliseconds apart must not find the prompt on the same row.
    await Bun.sleep(1);
  }
}

await runHooks('SessionStart', { source: 'startup' }, 'startup');
draw('Fake Claude ready\n> ');
process.stdout.write(ASK_FOR_PASTE_MARKS);
const letters = new TextDecoder();
for await (const typed of process.stdin) {
  if (restless) {
    restless = false;
    void moves();
  }
  box.type(letters.decode(typed as Uint8Array, { stream: true }));
}
