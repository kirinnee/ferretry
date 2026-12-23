/**
 * THE STAND-IN FOR CLAUDE CODE (a test double for the morning walk; never a login, never a network call).
 *
 * The test servers have no `claude` and no account. A ferret's pane runs this program instead, as `claude` (the rig puts a shim
 * named `claude` first on the daemon's PATH). It is shaped like the real thing in the two ways the daemon looks:
 *   1. the pane shows a ready prompt (`> ` at column 0, redrawn after every turn);
 *   2. a transcript is written at <CLAUDE_CONFIG_DIR>/projects/<cwd, every non-alphanumeric as '-'>/<session id>.jsonl, one JSON
 *      record per line, shaped like the fixtures in packages/plugins/claude-code/tests/fixtures/tail/ (user records, assistant
 *      records per content block sharing one message id, tool_use / tool_result pairs, usage, model).
 *
 * What it SAYS is made up (it is not a model). What it DOES is real: every `RUN:` line of a message is run in a real shell, so
 * `fy new` / `fy send` / `fy ask` start from THIS pane's own environment (FY_SESSION_TOKEN etc.), exactly as a real agent's
 * Bash tool would. The transcript records the command and its real output.
 *
 * A message line is a whole message. Directives, one per line inside the message (the daemon may deliver newlines as spaces; a
 * `RUN:` also ends at a ` || ` separator):
 *   RUN: <shell command>        run it in a real shell as a Bash tool call (start record, real children, end record)
 *   WRITE: <file> <<< <text>    a Write tool call that really writes the file (\n in the text is a newline)
 *   ASK: <question>             end the turn with the question to the person as the answer text
 *   SLEEP: <seconds>            a long Bash tool call (sleep), so a ferret is visibly "working" for a while
 * Anything else is just talked to: a thinking part, one small Bash call, and an answer that quotes the message.
 */
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const MODEL = process.env.WALK_STANDIN_MODEL ?? 'claude-sonnet-5-5';
const VERSION = '2.1.327';

if (process.argv.includes('--version') || process.argv.includes('-v')) {
  console.log('2.1.327 (Claude Code)');
  process.exit(0);
}

let sid = '';
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  if ((argv[i] === '--session-id' || argv[i] === '--resume') && argv[i + 1] !== undefined) sid = argv[i + 1] as string;
}
if (sid === '') sid = crypto.randomUUID();

const cwd = process.cwd();
const config = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
const folder = join(config, 'projects', cwd.replace(/[^A-Za-z0-9]/gu, '-'));
mkdirSync(folder, { recursive: true });
const transcript = join(folder, `${sid}.jsonl`);

let last: string | null = null;
let serial = 0;
const uuid = (): string => `${crypto.randomUUID()}`;
const now = (): string => new Date().toISOString();
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));

const write = (record: Record<string, unknown>): string => {
  const id = uuid();
  const line = {
    parentUuid: last,
    isSidechain: false,
    cwd,
    sessionId: sid,
    version: VERSION,
    userType: 'external',
    uuid: id,
    timestamp: now(),
    ...record,
  };
  appendFileSync(transcript, `${JSON.stringify(line)}\n`);
  last = id;
  serial += 1;
  return id;
};

let inTokens = 0;
let outTokens = 0;
const usage = (output: number): Record<string, number> => {
  const input = 40 + Math.floor(Math.random() * 30);
  inTokens += input;
  outTokens += output;
  return {
    input_tokens: input,
    output_tokens: output,
    cache_read_input_tokens: 9000 + serial * 150,
    cache_creation_input_tokens: 200 + (serial % 5) * 20,
  };
};

const assistant = (messageId: string, content: Record<string, unknown>, stop: 'tool_use' | 'end_turn', output: number): string =>
  write({
    type: 'assistant',
    message: { id: messageId, role: 'assistant', model: MODEL, content: [content], stop_reason: stop, usage: usage(output) },
  });

const toolResult = (toolUseId: string, text: string, isError = false): void => {
  write({
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: text, is_error: isError }] },
    toolUseResult: { stdout: text, stderr: '', interrupted: false },
  });
};

/** A real shell command; resolves with its real output (bounded). */
const runShell = (command: string, ms: number): Promise<{ out: string; code: number }> =>
  new Promise(done => {
    let out = '';
    const child = spawn('sh', ['-c', command], { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    const pump = (chunk: Buffer): void => {
      out += chunk.toString();
    };
    child.stdout.on('data', pump);
    child.stderr.on('data', pump);
    const timer = setTimeout(() => child.kill('SIGTERM'), ms);
    child.on('close', code => {
      clearTimeout(timer);
      done({ out: out.slice(-4000).trim(), code: code ?? 1 });
    });
    child.on('error', error => {
      clearTimeout(timer);
      done({ out: String(error), code: 127 });
    });
  });

const bash = async (messageId: string, command: string, description: string, ms = 120_000): Promise<string> => {
  const tool = `toolu_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;
  assistant(messageId, { type: 'tool_use', id: tool, name: 'Bash', input: { command, description } }, 'tool_use', 60 + command.length);
  const { out, code } = await runShell(command, ms);
  toolResult(tool, out === '' ? '(no output)' : out, code !== 0);
  return out;
};

const thinking = (messageId: string, text: string): void => {
  assistant(
    messageId,
    { type: 'thinking', thinking: text, signature: `sig-${crypto.randomUUID().slice(0, 12)}` },
    'tool_use',
    30 + text.length / 4,
  );
};

const turn = async (message: string): Promise<void> => {
  write({ type: 'user', message: { role: 'user', content: message }, origin: { kind: 'human' } });
  const messageId = `msg_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;
  const lines = message
    .split(/\n| \|\| /u)
    .map(line => line.trim())
    .filter(Boolean);
  const directives = lines.filter(line => /^(RUN|WRITE|ASK|SLEEP):/u.test(line));
  thinking(messageId, `The person wrote: "${message.slice(0, 160)}". I will answer in plain words and do what they asked.`);
  let question = '';
  if (directives.length === 0) {
    await bash(messageId, 'echo "stand-in: looking around" && pwd && (echo nested one; (echo nested two; sleep 1))', 'Look around the folder');
  }
  for (const directive of directives) {
    const [kind, ...rest] = directive.split(':');
    const body = rest.join(':').trim();
    if (kind === 'RUN') {
      await bash(messageId, body, `Run: ${body.slice(0, 60)}`);
    } else if (kind === 'SLEEP') {
      await bash(messageId, `sh -c 'echo working; sleep ${Math.max(1, Number(body) || 5)}; echo done'`, 'A long step');
    } else if (kind === 'WRITE') {
      const [file, text] = body.split(' <<< ');
      const path = resolve(cwd, (file ?? 'notes.md').trim());
      mkdirSync(dirname(path), { recursive: true });
      const content = (text ?? 'written by the stand-in').replaceAll('\\n', '\n');
      writeFileSync(path, content);
      const tool = `toolu_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;
      assistant(messageId, { type: 'tool_use', id: tool, name: 'Write', input: { file_path: path, content } }, 'tool_use', 80 + content.length / 4);
      toolResult(tool, `File created successfully at: ${path}`);
    } else if (kind === 'ASK') {
      question = body;
    }
  }
  const answer =
    question !== ''
      ? question
      : `Done. You said: "${message.replace(/\s+/gu, ' ').slice(0, 120)}". (stand-in reply: ${inTokens} in / ${outTokens} out so far)`;
  assistant(messageId, { type: 'text', text: answer }, 'end_turn', 20 + answer.length / 4);
};

process.stdout.write('Stand-in Claude ready\n> ');
const reader = createInterface({ input: process.stdin });
let chain: Promise<void> = Promise.resolve();
reader.on('line', line => {
  const text = line.trim();
  if (text === '') {
    process.stdout.write('> ');
    return;
  }
  chain = chain
    .then(() => turn(text))
    .catch(error => {
      process.stderr.write(`stand-in turn failed: ${String(error).slice(0, 200)}\n`);
    })
    .then(() => {
      process.stdout.write('\n> ');
    });
});
reader.on('close', () => {
  void chain.then(() => sleep(600_000)).then(() => process.exit(0));
});
