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
 *   NEST: <seconds> <MB>        one Bash call whose command really runs nix > bun > tsc (links to the real bun under those names);
 *                               the innermost really burns CPU for <seconds> and holds <MB> of memory: the real call meter reads it
 *   SAY: <text>                 the answer is exactly this text (marks such as +project &F1 ^A1 :ferret @file are then links in the chat)
 *   WORK: <seconds>             about <seconds> of ordinary turns (a small command, an answer, tokens) so numbers keep moving
 * ASK: is a REAL question to the person: an AskUserQuestion tool call with no result yet; the NEXT message line is the answer, which
 * is recorded as its result, and the ferret says it received it.
 * Anything else is just talked to: a thinking part, one small Bash call, and an answer that quotes the message.
 */
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const MODEL = process.env.WALK_STANDIN_MODEL ?? 'claude-sonnet-5-5';
const VERSION = '2.1.327';

// The daemon asks the program about itself before it launches (`--help`: does it accept Auto mode, which flags exist).
if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(`Usage: claude [options] [command] [prompt]

Claude Code (stand-in for the morning walk)

Options:
  -v, --version                     Output the version number
  -h, --help                        Display help for command
  --session-id <uuid>               Use a specific session ID for the conversation
  -r, --resume [value]              Resume a conversation by session ID
  -c, --continue                    Continue the most recent conversation
  --model <model>                   Model for the current session
  --permission-mode <mode>          Permission mode to use for the session (choices: "acceptEdits", "auto", "bypassPermissions", "default", "dontAsk", "plan")
  --dangerously-skip-permissions    Bypass all permission checks
  --mcp-config <configs...>         Load MCP servers from JSON files or strings
  --settings <file-or-json>         Path to a settings JSON file or a JSON string
  --append-system-prompt <prompt>   Append a system prompt to the default system prompt
  --add-dir <directories...>        Additional directories to allow tool access to
  --channels <servers...>           Channels for this session
`);
  process.exit(0);
}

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

// Real nested processes for the command tree: `nix` runs `bun` runs `tsc`, each a link to the real bun under that name, so the
// call meter reads /proc for real (comm = the link's name). Only the names are made up; the CPU and memory are really used.
const walkBin = join(mkdtempSync(join(tmpdir(), 'walk-bin-')));
for (const name of ['nix', 'bun', 'tsc']) {
  try {
    symlinkSync(process.execPath, join(walkBin, name));
  } catch {
    /* exists */
  }
}
const burnScript = (seconds: number, mb: number): string =>
  `const hold=Buffer.alloc(${String(mb)}*1024*1024,1);const t=Date.now();let x=0;while(Date.now()-t<${String(seconds * 1000)}){x+=Math.sqrt(Math.random());}console.log('tsc done',hold.length>0,x>0)`;
const nestedCommand = (seconds: number, mb: number): string => {
  const bunLevel = `const r=Bun.spawnSync(['tsc','-e',${JSON.stringify(burnScript(seconds, mb))}],{stdout:'inherit',stderr:'inherit'});process.exit(r.exitCode)`;
  const nixLevel = `const r=Bun.spawnSync(['bun','-e',${JSON.stringify(bunLevel)}],{stdout:'inherit',stderr:'inherit'});process.exit(r.exitCode)`;
  return `nix -e ${JSON.stringify(nixLevel)}`;
};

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

const assistant = (
  messageId: string,
  content: Record<string, unknown>,
  stop: 'tool_use' | 'end_turn',
  output: number,
): string =>
  write({
    type: 'assistant',
    message: {
      id: messageId,
      role: 'assistant',
      model: MODEL,
      content: [content],
      stop_reason: stop,
      usage: usage(output),
    },
  });

const toolResult = (toolUseId: string, text: string, isError = false): void => {
  write({
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: toolUseId, content: text, is_error: isError }],
    },
    toolUseResult: { stdout: text, stderr: '', interrupted: false },
  });
};

/** A real shell command; resolves with its real output (bounded). */
const runShell = (command: string, ms: number, tool: string): Promise<{ out: string; code: number }> =>
  new Promise(done => {
    let out = '';
    // Claude writes a `call-started` line when a command really begins (after hooks and permission); the call meter needs it,
    // and the command must LEAD ITS OWN SESSION (`detached`), directly under this pane's root, as Claude's Bash tool does.
    appendFileSync(
      transcript,
      `${JSON.stringify({ type: 'call-started', sessionId: sid, timestamp: now(), toolUseId: tool, name: 'Bash' })}\n`,
    );
    const child = spawn('sh', ['-c', command], {
      cwd,
      env: { ...process.env, PATH: `${walkBin}:${process.env.PATH ?? ''}` },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    const pump = (chunk: Buffer): void => {
      out += chunk.toString();
    };
    child.stdout.on('data', pump);
    child.stderr.on('data', pump);
    const timer = setTimeout(() => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, 'SIGTERM');
      } catch {
        /* gone */
      }
    }, ms);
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
  assistant(
    messageId,
    { type: 'tool_use', id: tool, name: 'Bash', input: { command, description } },
    'tool_use',
    60 + command.length,
  );
  const { out, code } = await runShell(command, ms, tool);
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

/**
 * The daemon hands a ferret a brief or a long message as "Read the file <path>.md now, then follow every instruction inside it":
 * a real agent reads that file with a tool. The stand-in does the same: the directives are read from the file's own lines.
 */
const expand = (message: string): string => {
  const found = /Read the (?:queued message )?file (?:at )?(\/\S+?\.md)\b/u.exec(message);
  if (found?.[1] === undefined) return message;
  try {
    return readFileSync(found[1], 'utf8');
  } catch {
    return message;
  }
};

let askTool = '';
let askText = '';
const turn = async (message: string): Promise<void> => {
  if (askTool !== '') {
    // this line is the answer to the open question
    toolResult(
      askTool,
      `User has answered your questions: "${askText}"="${message.replace(/"/gu, "'").slice(0, 300)}". You can now continue.`,
    );
    askTool = '';
    askText = '';
    const id = `msg_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;
    const said = `I received your answer: "${message.replace(/\s+/gu, ' ').slice(0, 120)}". Thank you.`;
    assistant(id, { type: 'text', text: said }, 'end_turn', 20 + said.length / 4);
    return;
  }
  write({ type: 'user', message: { role: 'user', content: message }, origin: { kind: 'human' } });
  const messageId = `msg_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;
  const lines = expand(message)
    .split(/\n| \|\| | ## /u)
    .map(line => line.trim())
    .filter(Boolean);
  const directives = lines.filter(line => /^(RUN|WRITE|ASK|SLEEP|NEST|WORK|SAY):/u.test(line));
  thinking(
    messageId,
    `The person wrote: "${message.slice(0, 160)}". I will answer in plain words and do what they asked.`,
  );
  let question = '';
  let said = '';
  if (directives.length === 0) {
    await bash(
      messageId,
      'echo "stand-in: looking around" && pwd && (echo nested one; (echo nested two; sleep 1))',
      'Look around the folder',
    );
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
      assistant(
        messageId,
        { type: 'tool_use', id: tool, name: 'Write', input: { file_path: path, content } },
        'tool_use',
        80 + content.length / 4,
      );
      toolResult(tool, `File created successfully at: ${path}`);
    } else if (kind === 'NEST') {
      const [sec, mb] = body.split(/\s+/u);
      await bash(
        messageId,
        nestedCommand(Math.max(1, Number(sec) || 6), Math.max(8, Number(mb) || 120)),
        'Type check the project (nix > bun > tsc)',
      );
    } else if (kind === 'WORK') {
      const until = Date.now() + Math.max(2, Number(body) || 20) * 1000;
      let round = 0;
      while (Date.now() < until) {
        round += 1;
        const id = `msg_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;
        thinking(id, `Round ${round}: look at the next thing and report it.`);
        await bash(id, `echo round ${round}; sleep 2`, `Round ${round}`);
        assistant(
          id,
          { type: 'text', text: `Round ${round} done (${inTokens} in / ${outTokens} out so far).` },
          'end_turn',
          40 + round,
        );
      }
    } else if (kind === 'SAY') {
      said = body;
    } else if (kind === 'ASK') {
      question = body;
    }
  }
  if (question !== '') {
    // A real question to the person: the tool call stays open until a message arrives.
    askTool = `toolu_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;
    askText = question;
    assistant(
      messageId,
      {
        type: 'tool_use',
        id: askTool,
        name: 'AskUserQuestion',
        input: {
          questions: [
            {
              question,
              header: 'Question',
              multiSelect: false,
              options: [
                { label: 'Yes', description: 'Go ahead' },
                { label: 'No', description: 'Do not' },
              ],
            },
          ],
        },
      },
      'tool_use',
      50 + question.length / 4,
    );
    return;
  }
  const answer =
    said !== ''
      ? said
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
