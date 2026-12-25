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
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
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

// ── REAL MODE (MW_REAL_CLAUDE=<path of the real Claude Code program>): the real program runs in this pane, pointed at a made-up
// /v1/messages model server started here (no network, no login: its key is made up). A message holding a "PERMIT: <command>" line makes the
// model ask for ONE Bash call with that command (no description); anything else gets a short text reply. The daemon, the Warden and the
// app then see the harness as it really is (its own dialogs, hooks and transcript); only the model is made up.
if (process.env.MW_REAL_CLAUDE !== undefined && process.env.MW_REAL_CLAUDE !== '') {
  const flatText = (c: unknown): string =>
    typeof c === 'string'
      ? c
      : Array.isArray(c)
        ? c.map(b => (b?.type === 'text' ? String(b.text) : '')).join('\n')
        : '';
  const hasToolResult = (c: unknown): boolean => Array.isArray(c) && c.some(b => b?.type === 'tool_result');
  const frame = ([n, d]: [string, unknown]): string => `event: ${n}\ndata: ${JSON.stringify(d)}\n\n`;
  // THE HONEST MODEL (brent, 24 Dec): a real model has not finished its message when the tool call's block ends: the end of the message
  // (message_delta + message_stop) comes 1 to 3 s later (MW_HONEST_MS, default 2000; MW_HONEST_MS=30000 is the slow variant; 0 = the old
  // all-at-once stand-in). Claude Code writes the assistant record of the call to its file only when the message is complete, and asks
  // its permission question while the message is still open, so the file has NO call while the question stands (as with a real model).
  const honestMs = Number(process.env.MW_HONEST_MS ?? '2000');
  const sseOf = (events: [string, unknown][]): Response => {
    const isTool = events.some(
      ([n, d]) =>
        n === 'content_block_start' && (d as { content_block?: { type?: string } }).content_block?.type === 'tool_use',
    );
    const cut = events.findIndex(([n]) => n === 'message_delta');
    if (!isTool || honestMs <= 0 || cut < 0)
      return new Response(events.map(frame).join(''), { headers: { 'content-type': 'text/event-stream' } });
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        for (const e of events.slice(0, cut)) controller.enqueue(enc.encode(frame(e)));
        await new Promise(r => setTimeout(r, honestMs));
        for (const e of events.slice(cut)) controller.enqueue(enc.encode(frame(e)));
        controller.close();
      },
    });
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
  };
  // the limit ends by itself at the reset: MW_LIMIT_RESET_S seconds after this model server started (one hour by default)
  // which window is spent: five_hour (default), seven_day, seven_day_opus, seven_day_sonnet (MW_LIMIT_KIND)
  const limitKind = process.env.MW_LIMIT_KIND ?? 'five_hour';
  let authCalls = 0;
  let errorNowFired = false;
  let errWindowStart: number | undefined;
  let errAlways = false;
  const limitAbbrev =
    limitKind === 'five_hour'
      ? '5h'
      : limitKind === 'seven_day'
        ? '7d'
        : limitKind.replace('seven_day', '7d').replace('_', '-');
  const limitUntil = Date.now() / 1000 + Number(process.env.MW_LIMIT_RESET_S ?? '3600');
  const modelServer = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (request.method === 'GET') return Response.json({ data: [], has_more: false });
      const text = await request.text();
      if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
      // MW_AUTH_FAIL_AT=<n>: from the n-th message the program sends, the login is "ended": Anthropic's 401 for a revoked token (made-up words only).
      // 1 = an idle ferret's first message; 2 = in the middle of a turn (the first call asked for a tool, the answer to its result is refused)
      if (process.env.MW_AUTH_FAIL_AT !== undefined && url.pathname.endsWith('/messages')) {
        authCalls += 1;
        if (authCalls >= Number(process.env.MW_AUTH_FAIL_AT)) {
          return new Response(
            JSON.stringify({
              type: 'error',
              error: {
                type: 'authentication_error',
                message: 'OAuth token has been revoked. Please obtain a new token or refresh your existing token.',
              },
            }),
            { status: 401, headers: { 'content-type': 'application/json' } },
          );
        }
      }
      // MW_LIMIT=1: this login is "at its limit": every message the program sends is refused the way Anthropic refuses a subscription at its limit
      // (429 + the unified rate-limit headers; the reset is MW_LIMIT_RESET_S seconds from now, one hour by default). Made-up words only.
      if (process.env.MW_LIMIT === '1' && url.pathname.endsWith('/messages') && Date.now() / 1000 < limitUntil) {
        const reset = Math.floor(limitUntil);
        return new Response(
          JSON.stringify({
            type: 'error',
            error: {
              type: 'rate_limit_error',
              message: 'Number of request tokens has exceeded your per-minute rate limit',
            },
          }),
          {
            status: 429,
            headers: {
              'content-type': 'application/json',
              'anthropic-ratelimit-unified-status': 'rejected',
              'anthropic-ratelimit-unified-reset': String(reset),
              'anthropic-ratelimit-unified-representative-claim': limitKind,
              [`anthropic-ratelimit-unified-${limitAbbrev}-status`]: 'rejected',
              [`anthropic-ratelimit-unified-${limitAbbrev}-reset`]: String(reset),
              [`anthropic-ratelimit-unified-${limitAbbrev}-utilization`]: '1',
              'anthropic-ratelimit-unified-overage-status': 'rejected',
              'anthropic-ratelimit-unified-overage-disabled-reason': 'org_level_disabled',
              'retry-after': '3600',
            },
          },
        );
      }
      const body = (() => {
        try {
          return JSON.parse(text) as {
            stream?: boolean;
            model?: string;
            messages?: { role?: string; content?: unknown }[];
            tools?: unknown[];
          };
        } catch {
          return {} as {
            stream?: boolean;
            model?: string;
            messages?: { role?: string; content?: unknown }[];
            tools?: unknown[];
          };
        }
      })();
      const msgs = body.messages ?? [];
      const message = {
        id: `msg_${Date.now()}`,
        type: 'message',
        role: 'assistant',
        model: body.model ?? 'fake',
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 5 },
      };
      if (body.stream !== true)
        return Response.json({ ...message, content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn' });
      const lastToolResult = (all: readonly { role?: string; content?: unknown }[]): string => {
        for (let i = all.length - 1; i >= 0; i -= 1) {
          const c = all[i]?.content;
          if (all[i]?.role === 'user' && Array.isArray(c)) {
            const r = c.find((b: { type?: string }) => b.type === 'tool_result');
            if (r !== undefined) return JSON.stringify(r).replace(/\s+/gu, ' ').slice(0, 220);
          }
        }
        return '-';
      };
      let lastPrompt = -1;
      msgs.forEach((m, i) => {
        if (
          m.role === 'user' &&
          !hasToolResult(m.content) &&
          flatText(m.content).trim() !== '' &&
          !flatText(m.content).startsWith('[Request interrupted')
        )
          lastPrompt = i;
      });
      let k = 0;
      msgs.forEach((m, i) => {
        if (i > lastPrompt && m.role === 'user' && hasToolResult(m.content)) k += 1;
      });
      let prompt = lastPrompt >= 0 ? flatText(msgs[lastPrompt]?.content) : '';
      const fileM = /(\/\S*turns\/turn-\d+\.md)/u.exec(prompt);
      if (fileM !== null) {
        try {
          prompt += `\n${readFileSync(fileM[1] as string, 'utf8')}`;
        } catch {
          // none
        }
      }
      // The brief of a helper (the first line of its task, read from its turn file) can ask for an error of the service, once, at its FIRST call:
      //  ERROR-NOW: for MW_ERR_S seconds (default 300, longer than Claude's own retries) every call is answered with Anthropic's 529 "overloaded_error";
      //             Claude tries again a number of times and then writes its error record (a turn that ends in an error); later the model answers again
      //  ERROR-NOW ERROR-ALWAYS: the 529 for ever (a push that wakes nothing)     ERROR-401: ONE call gets the 401 of an ended login (another rule)
      // Only a LINE THAT STARTS with the word counts (a lead that runs "fy new ... ERROR-NOW" must not break itself). Made-up words only.
      if (/^ERROR-NOW/mu.test(prompt) && errWindowStart === undefined) errWindowStart = Date.now();
      if (/^ERROR-NOW ERROR-ALWAYS/mu.test(prompt)) errAlways = true;
      const inErrWindow =
        errWindowStart !== undefined && Date.now() - errWindowStart < Number(process.env.MW_ERR_S ?? '300') * 1000;
      if (inErrWindow || errAlways) {
        return new Response(
          JSON.stringify({
            type: 'error',
            error: { type: 'overloaded_error', message: 'Overloaded (made up for the walk)' },
          }),
          { status: 529, headers: { 'content-type': 'application/json' } },
        );
      }
      if (!errorNowFired && /^ERROR-401/mu.test(prompt)) {
        errorNowFired = true;
        return new Response(
          JSON.stringify({
            type: 'error',
            error: {
              type: 'authentication_error',
              message: 'OAuth token has been revoked. Please obtain a new token or refresh your existing token.',
            },
          }),
          { status: 401, headers: { 'content-type': 'application/json' } },
        );
      }
      const permitLine = k === 0 ? (/^PERMIT: (.+)$/mu.exec(prompt)?.[1]?.trim() ?? '') : '';
      // "PERMIT-TOOL: <ToolName> ## <json input>" asks for ONE call of that tool instead of Bash (web fetch, write, an MCP tool)
      const toolLine = k === 0 ? (/^PERMIT-TOOL: (.+)$/mu.exec(prompt)?.[1]?.trim() ?? '') : '';
      const [toolName = '', toolJson = '{}'] = toolLine.split(' ## ');
      const toolInput = ((): Record<string, unknown> => {
        try {
          return JSON.parse(toolJson) as Record<string, unknown>;
        } catch {
          return {};
        }
      })();
      const [rawCommand = '', description = ''] = permitLine.split(' ## ');
      const bigKb = /^BIGDOC (\d+)$/u.exec(rawCommand.trim())?.[1];
      // BIGDOC <kb>: ONE Bash call whose command is a long here-document appended to a file (about <kb> KB of made-up filler)
      const bigLines =
        bigKb === undefined
          ? []
          : Array.from(
              { length: Math.ceil((Number(bigKb) * 1024) / 100) },
              (_, i) =>
                `filler line ${String(i).padStart(5, '0')} made up for the walk, nothing real: abcdefghijklmnopqrstuvwxyz abcdefghijklmnopqrstuv`,
            );
      const command =
        bigKb === undefined
          ? rawCommand.replaceAll('\\n', '\n').replaceAll('\\u200b', '\u200b')
          : `cat >> big-heredoc.txt <<'EOF_MADE_UP'\n${bigLines.join('\n')}\nEOF_MADE_UP\nwc -c big-heredoc.txt`;
      appendFileSync(
        '/tmp/mw-real-model.log',
        `${new Date().toISOString()} k=${String(k)} command=${(command || '-').slice(0, 120)} prompt=${prompt.slice(-90).replace(/\s+/gu, ' ')} result=${lastToolResult(msgs)}\n`,
      );
      const ev: [string, unknown][] = [
        ['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }],
      ];
      if (command !== '' || toolName !== '')
        ev.push(
          [
            'content_block_start',
            {
              type: 'content_block_start',
              index: 0,
              content_block: {
                type: 'tool_use',
                id: `toolu_${Date.now()}_${String(k)}`,
                name: toolName === '' ? 'Bash' : toolName,
                input: {},
              },
            },
          ],
          [
            'content_block_delta',
            {
              type: 'content_block_delta',
              index: 0,
              delta: {
                type: 'input_json_delta',
                partial_json: JSON.stringify(
                  toolName !== '' ? toolInput : description === '' ? { command } : { command, description },
                ),
              },
            },
          ],
          ['content_block_stop', { type: 'content_block_stop', index: 0 }],
          [
            'message_delta',
            {
              type: 'message_delta',
              delta: { stop_reason: 'tool_use', stop_sequence: null },
              usage: { output_tokens: 5 },
            },
          ],
        );
      else
        ev.push(
          ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
          [
            'content_block_delta',
            { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Done (made-up model).' } },
          ],
          ['content_block_stop', { type: 'content_block_stop', index: 0 }],
          [
            'message_delta',
            {
              type: 'message_delta',
              delta: { stop_reason: 'end_turn', stop_sequence: null },
              usage: { output_tokens: 5 },
            },
          ],
        );
      ev.push(['message_stop', { type: 'message_stop' }]);
      return sseOf(ev);
    },
  });
  const dynMcp = join(process.cwd(), '.mcp-dyn.json');
  const realArgs = existsSync(dynMcp) ? ['--mcp-config', dynMcp, ...process.argv.slice(2)] : process.argv.slice(2);
  const realChild = spawn(process.env.MW_REAL_CLAUDE, realArgs, {
    stdio: 'inherit',
    env: {
      ...process.env,
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${String(modelServer.port)}`,
      // a login that is a subscription (a made-up OAuth token) is drawn by the program as a subscriber: no API key beside it
      ...(process.env.CLAUDE_CODE_OAUTH_TOKEN === undefined
        ? { ANTHROPIC_AUTH_TOKEN: process.env.ANTHROPIC_AUTH_TOKEN ?? 'made-up-key' }
        : {}),
    },
  });
  realChild.on('close', code => process.exit(code ?? 0));
  await new Promise<never>(() => undefined);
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

// ── THE SCREEN. Claude Code paints: the conversation (a user prompt as a flush `❯ ` row, an assistant block as a flush `● `
// row and rows indented two columns, a tool call as `● Name(args)` with a `⎿` result row), a status row, the composer between two
// flush rules (`❯ ` and the cursor right after it), a footer. The daemon reads this pane for the unsent text in the box and, while a
// turn runs, for the reply being written (a "draft"): so the stand-in paints the same shapes and repaints about every 0.55 s.
const screenRows: string[] = [];
let liveRows: string[] = [];
let status = '';
const columns = (): number => process.stdout.columns ?? 100;
const wrapped = (prefix: string, text: string): string[] => {
  const width = Math.max(24, columns() - 2);
  const out: string[] = [];
  for (const paragraph of text.split('\n')) {
    let row = '';
    for (const piece of paragraph.split(' ')) {
      const parts =
        piece.length > width ? (piece.match(new RegExp(`.{1,${String(width)}}`, 'gu')) ?? [piece]) : [piece];
      for (const word of parts) {
        if (row !== '' && `${row} ${word}`.length > width) {
          out.push(row);
          row = word;
        } else row = row === '' ? word : `${row} ${word}`;
      }
    }
    out.push(row);
  }
  return out.map((row, index) => (index === 0 ? prefix : '  ') + row);
};
let typed = '';
/** A Claude Code tool-permission dialog (shape read off the 2.1.281 fixture): while it is up the box is gone, as in the real program. */
let dialog: string[] | undefined;
let permitResolve: ((choice: number) => void) | undefined;
let permitCursor = 1;
let dialogBuild: (() => string[]) | undefined;
const alwaysAllowed = new Set<string>();
const PERMIT_LOG = '/tmp/mw-standin-permit.log';
const permitNote = (text: string): void => {
  try {
    appendFileSync(PERMIT_LOG, `${new Date().toISOString()} pid ${String(process.pid)} ${text}\n`);
  } catch {
    // a log is a help, never a reason to fail
  }
};
const dialogRows = (command: string): string[] => {
  const mark = (n: number): string => (permitCursor === n ? '❯ ' : '  ');
  return [
    '─'.repeat(columns()),
    ' Bash command',
    ' Tip: auto mode handles these prompts for you — choose "switch to auto mode" below',
    '',
    `   ${command}`,
    '',
    ' This command requires approval',
    '',
    ' Do you want to proceed?',
    ` ${mark(1)}1. Yes`,
    ` ${mark(2)}2. Yes, and don’t ask again for: ${command}`,
    ` ${mark(3)}3. Yes, and switch to auto mode · auto mode handles these prompts for you`,
    ` ${mark(4)}4. No`,
    '',
    ' Esc to cancel · Tab to amend',
  ];
};
/** Messages that arrived while a turn runs: Claude draws each as a `❯` row ABOVE the spinner, closed by a send-now hint. */
const queued: string[] = [];
const paint = (): void => {
  if (!process.stdout.isTTY) return;
  const height = process.stdout.rows ?? 30;
  if (dialog !== undefined) {
    const roomD = Math.max(3, height - dialog.length);
    const shownD = [...screenRows, ...liveRows].slice(-roomD);
    process.stdout.write(
      `\x1b[H\x1b[2J${[...shownD, ...Array.from({ length: roomD - shownD.length }, () => ''), ...dialog].join('\r\n')}`,
    );
    return;
  }
  const rule = '─'.repeat(columns());
  const foot = ['  ⏵⏵ auto mode on (shift+tab to cycle)'];
  const box = wrapped('❯ ', typed);
  const queueRows =
    queued.length === 0 ? [] : [...queued.flatMap(q => wrapped('❯ ', q)), '  ctrl+x ctrl+s to send now', ''];
  const bottom = [...queueRows, status, rule, ...box, rule, ...foot];
  const room = Math.max(3, height - bottom.length);
  const shown = [...screenRows, ...liveRows].slice(-room);
  const screen = [...shown, ...Array.from({ length: room - shown.length }, () => ''), ...bottom];
  process.stdout.write(
    `\x1b[H\x1b[2J${screen.join('\r\n')}\x1b[${room + 2 + box.length};${Math.min(columns(), (box.at(-1) ?? '❯ ').length + 1)}H`,
  );
};
const pushRows = (rows: string[]): void => {
  screenRows.push(...rows);
  paint();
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
  outTokens += Math.round(output);
  return {
    input_tokens: input,
    output_tokens: Math.round(output),
    cache_read_input_tokens: 9000 + serial * 150,
    cache_creation_input_tokens: 0,
  };
};

/** An assistant text block: painted, then written to the transcript when it ENDS (Claude's file only gets a block when it is finished). */
const sayBlock = (messageId: string, text: string, stop: 'tool_use' | 'end_turn'): void => {
  liveRows = [];
  pushRows([...wrapped('● ', text), '']);
  assistant(messageId, { type: 'text', text }, stop, 20 + text.length / 4);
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
      try {
        appendFileSync(
          process.env.MW_STANDIN_RUNLOG ?? join(tmpdir(), 'mw-standin-runs.log'),
          `${now()} cwd=${cwd} cmd=${command.slice(0, 300)} -> exit ${String(code ?? 1)}: ${out.slice(-600).replace(/\s+/gu, ' ')}\n`,
        );
      } catch {
        /* the log is a help, never a reason to fail */
      }
      done({ out: out.slice(-4000).trim(), code: code ?? 1 });
    });
    child.on('error', error => {
      clearTimeout(timer);
      done({ out: String(error), code: 127 });
    });
  });

const bash = async (messageId: string, command: string, description: string, ms = 120_000): Promise<string> => {
  const tool = `toolu_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;
  pushRows([`● Bash(${command.replace(/\s+/gu, ' ').slice(0, Math.max(10, columns() - 12))})`]);
  status = '✻ Running… (3s · esc to interrupt)';
  paint();
  assistant(
    messageId,
    { type: 'tool_use', id: tool, name: 'Bash', input: { command, description } },
    'tool_use',
    60 + command.length,
  );
  const { out, code } = await runShell(command, ms, tool);
  toolResult(tool, out === '' ? '(no output)' : out, code !== 0);
  pushRows([`  ⎿  ${(out.split('\n')[0] ?? '').slice(0, Math.max(10, columns() - 8)) || '(no output)'}`]);
  return out;
};

/**
 * A tool call that Claude has NOT been allowed to run: the transcript gets the tool_use first (the pending call the Warden reads), the pane shows the
 * dialog and waits for a key (1 Yes, 2 Yes and do not ask again, 3 Yes + auto mode, 4 No / Esc). A Yes runs the command for real (and logs it); a No
 * runs nothing and writes Claude's own rejection result. Every key and every outcome is logged to /tmp/mw-standin-permit.log.
 */
const permit = async (messageId: string, command: string): Promise<void> => {
  const tool = `toolu_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;
  pushRows([`● Bash(${command.replace(/\s+/gu, ' ').slice(0, Math.max(10, columns() - 12))})`]);
  assistant(
    messageId,
    { type: 'tool_use', id: tool, name: 'Bash', input: { command } },
    'tool_use',
    60 + command.length,
  );
  let choice = 1;
  if (alwaysAllowed.has(command)) permitNote(`SKIPPED-DIALOG (always allowed) cmd=${command}`);
  else {
    permitNote(`SHOWN cmd=${command}`);
    choice = await new Promise<number>(resolve => {
      permitCursor = 1;
      permitResolve = resolve;
      dialogBuild = () => dialogRows(command);
      dialog = dialogBuild();
      paint();
    });
    dialog = undefined;
    permitResolve = undefined;
  }
  if (choice === 2) alwaysAllowed.add(command);
  if (choice === 4) {
    permitNote(`DENIED cmd=${command}`);
    toolResult(
      tool,
      "The user doesn't want to proceed with this tool use. The tool use was rejected. STOP what you are doing and wait for the user to tell you how to proceed.",
      true,
    );
    pushRows(['  ⎿  Interrupted · What should Claude do instead?']);
    return;
  }
  permitNote(`RUN choice=${String(choice)} cmd=${command}`);
  const { out, code } = await runShell(command, 60_000, tool);
  toolResult(tool, out === '' ? '(no output)' : out, code !== 0);
  pushRows([`  ⎿  ${(out.split('\n')[0] ?? '').slice(0, Math.max(10, columns() - 8)) || '(no output)'}`]);
};

/** A plain numbered harness dialog ("title | row | row"), held until a key: what Warden's "Teach it a screen" reads. */
const screenDialog = async (spec: string): Promise<void> => {
  const [title = 'Dialog', ...rows] = spec.split('|').map(part => part.trim());
  const build = (): string[] => [
    '─'.repeat(columns()),
    ` ${title}`,
    '',
    ...rows.map((row, i) => ` ${permitCursor === i + 1 ? '❯ ' : '  '}${String(i + 1)}. ${row}`),
    '',
    ' Enter to confirm · Esc to cancel',
  ];
  permitNote(`SCREEN SHOWN title=${title}`);
  const choice = await new Promise<number>(resolve => {
    permitCursor = 1;
    permitResolve = resolve;
    dialogBuild = build;
    dialog = build();
    paint();
  });
  dialog = undefined;
  permitResolve = undefined;
  permitNote(`SCREEN ANSWERED choice=${String(choice)} title=${title}`);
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

const WORDS =
  'the build is green and the canary holds while the owner reads this line of the ferret and the page keeps its place'.split(
    ' ',
  );
const words = (n: number, from: number): string =>
  Array.from({ length: n }, (_, i) => WORDS[(from + i) % WORDS.length]).join(' ');

/**
 * A reply that is WRITTEN OVER TIME, the way Claude Code writes one: text growing on the screen (repainted about every 0.55 s), then a
 * tool call (its heading, then a result), a second tool row that reads like words ("Listing project directory…"), then more text.
 * The transcript gets each block only when it ENDS (a text record, a tool_use, its tool_result); the growing part is on the pane only.
 */
let streamNo = 0;
/**
 * `variant`: `few` = the replies of this turn START with the same few words as other turns ("Done. …"), `pair` = the turn's second
 * block starts with the same 80 characters as its first. `tag` is put at the end of each block, so a landed block can be counted whole.
 */
const stream = async (
  messageId: string,
  seconds: number,
  alone = false,
  variant: 'unique' | 'few' | 'pair' = 'unique',
  tag = '',
): Promise<void> => {
  // every streamed answer has its OWN words (a counter shifts the sentence), so the same words in two rows at once is a copy, never an earlier turn
  streamNo += 1;
  const base = streamNo * 7;
  const part = (seconds * 1000) / 4;
  const growth = async (total: number, from: number, ms: number, prefix = '', suffix = ''): Promise<string> => {
    const end = Date.now() + ms;
    let count = 0;
    while (Date.now() < end) {
      count = Math.min(total, count + 5);
      liveRows = wrapped('● ', prefix + words(count, from));
      status = '✻ Writing… (5s · esc to interrupt)';
      paint();
      await sleep(550);
    }
    liveRows = [];
    return prefix + words(total, from) + suffix;
  };
  const first = await growth(
    60,
    base,
    part,
    variant === 'few' ? `Done. ${streamNo} ` : `Answer ${streamNo}. `,
    tag === '' ? '' : ` [${tag}a]`,
  );
  sayBlock(messageId, first, 'tool_use');
  const tool = `toolu_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;
  assistant(
    messageId,
    { type: 'tool_use', id: tool, name: 'Bash', input: { command: 'ls -la', description: 'List the folder' } },
    'tool_use',
    50,
  );
  liveRows = ['● Bash(ls -la)'];
  paint();
  const ran = runShell('sleep 3; ls -la | head -5', 20_000, tool);
  await sleep(3500);
  const { out } = await ran;
  toolResult(tool, out === '' ? '(no output)' : out);
  liveRows = [];
  pushRows(['● Bash(ls -la)', `  ⎿  ${(out.split('\n')[0] ?? '').slice(0, 60)}`]);
  // a running tool Claude names with words, no parentheses
  // Claude always paints a result row under a running heading; `alone` is the OLD shape (never seen from Claude), kept as an extra
  liveRows = alone ? ['● Listing project directory…'] : ['● Listing project directory…', '  ⎿  $ ls -la'];
  status = '✻ Running… (3s · esc to interrupt)';
  paint();
  await sleep(part / 2);
  liveRows = [];
  const tool2 = `toolu_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;
  assistant(
    messageId,
    { type: 'tool_use', id: tool2, name: 'Read', input: { file_path: join(cwd, 'README.md') } },
    'tool_use',
    40,
  );
  toolResult(tool2, 'Made-up README text');
  pushRows(['● Read(README.md)', '  ⎿  Read 1 line']);
  const second = await growth(
    70,
    base + 20,
    part,
    variant === 'pair'
      ? `${first.slice(0, 80)} then ${streamNo} `
      : variant === 'few'
        ? `Done. ${streamNo}b `
        : `Then ${streamNo}. `,
    tag === '' ? '' : ` [${tag}b]`,
  );
  sayBlock(messageId, second, 'end_turn');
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
    sayBlock(id, said, 'end_turn');
    status = '';
    paint();
    return;
  }
  write({ type: 'user', message: { role: 'user', content: message }, origin: { kind: 'human' } });
  const startedAt = Date.now();
  pushRows(wrapped('❯ ', message.replace(/\s+/gu, ' ').slice(0, 240)));
  status = '✢ Thinking… (1s · esc to interrupt)';
  paint();
  const messageId = `msg_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;
  const lines = expand(message)
    .split(/\n| \|\| | ## /u)
    .map(line => line.trim())
    .filter(Boolean);
  const signal = /run: (fy signal done "[^"]*")/iu.exec(expand(message))?.[1];
  const directives = lines.filter(line =>
    /^(RUN|WRITE|ASK|SLEEP|NEST|WORK|SAY|STREAM|MANY|PERMIT|SCREEN):/u.test(line),
  );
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
    } else if (kind === 'SCREEN') {
      await screenDialog(body);
    } else if (kind === 'PERMIT') {
      await permit(messageId, body);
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
        sayBlock(id, `Round ${round} done (${inTokens} in / ${outTokens} out so far).`, 'end_turn');
      }
    } else if (kind === 'MANY') {
      // a long history: n separate assistant messages, numbered, written at once (a chat of a long working day)
      const n = Math.max(1, Math.min(2000, Number(body) || 160));
      for (let i = 1; i <= n; i += 1) {
        const id = `msg_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;
        assistant(
          id,
          {
            type: 'text',
            text: `Message ${String(i).padStart(3, '0')} of ${String(n)}: ordinary words so the list is long enough to scroll.`,
          },
          'end_turn',
          20,
        );
      }
    } else if (kind === 'STREAM') {
      await stream(
        messageId,
        Math.max(6, Number(body.split(' ')[0]) || 24),
        /\balone\b/u.test(body),
        /\bpair\b/u.test(body) ? 'pair' : /\bfew\b/u.test(body) ? 'few' : 'unique',
        /#(\S+)/u.exec(body)?.[1] ?? '',
      );
    } else if (kind === 'SAY') {
      said = body.replaceAll('\\n', '\n');
    } else if (kind === 'ASK') {
      question = body;
    }
  }
  if (signal !== undefined) {
    sayBlock(messageId, `I am ${MODEL} (a stand-in for the morning walk, not a real model).`, 'tool_use');
    // exactly what a real ferret does: the plain command in its own pane. A stand-in never repairs what the daemon owes (the pane's
    // FY_SESSION_ID): if the command fails, its text is shown in the chat as the tool's error result.
    await bash(messageId, signal, 'Signal done');
    status = '';
    paint();
    return;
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
      : `${message
          .split(/\n\n+/u)
          .map(part => part.replace(/\s+/gu, ' ').trim())
          .filter(part => part !== '')
          // a message the daemon delivered together with others (one entry, blank lines between): one answer line each, so none is "nowhere"
          .map(part => `Done. You said: "${part.slice(0, 120)}".`)
          .join(' ')} (stand-in reply: ${inTokens} in / ${outTokens} out so far)`;
  sayBlock(messageId, answer, 'end_turn');
  status = `✻ Cooked for ${Math.max(1, Math.round((Date.now() - startedAt) / 1000))}s`;
  paint();
};

paint();
let chain: Promise<void> = Promise.resolve();
const onLine = (line: string): void => {
  const text = line.trim();
  if (text === '') {
    paint();
    return;
  }
  queued.push(text);
  paint();
  chain = chain
    .then(() => {
      queued.shift();
      return turn(text);
    })
    .catch(error => {
      process.stderr.write(`stand-in turn failed: ${String(error).slice(0, 200)}\n`);
    })
    .then(() => {
      paint();
    });
};
if (process.stdin.isTTY) {
  // Raw keys: the stand-in draws the box itself (a typed or pasted message, bracketed paste honoured), Enter submits.
  process.stdin.setRawMode(true);
  // Claude asks the terminal for bracketed paste, so tmux wraps a pasted (multi-line) message in markers and its newlines are not Enter
  process.stdout.write('\x1b[?2004h');
  let pasting = false;
  process.stdin.on('data', (chunk: Buffer) => {
    const text = chunk.toString('utf8');
    // DIAGNOSIS (dominik's order): every chunk the stand-in reads, with its length, whether it holds paste markers and Enter, and the time
    try {
      appendFileSync(
        '/tmp/mw-standin-chunks.log',
        `${new Date().toISOString()} pid ${String(process.pid)} len ${String(text.length)} paste-start ${String(text.includes('\x1b[200~'))} paste-end ${String(text.includes('\x1b[201~'))} enter ${String(/[\r\n]/u.test(text))} pasting-before ${String(pasting)} typed-before ${String(typed.length)} busy-queue ${String(queued.length)} head ${JSON.stringify(text.slice(0, 50))} tail ${JSON.stringify(text.slice(-30))}\n`,
      );
    } catch {
      // logging must never change what the stand-in does
    }
    if (permitResolve !== undefined) {
      permitNote(`KEY ${JSON.stringify(text)}`);
      let picked: number | undefined;
      if (text === '\x1b') picked = 4;
      else if (/^[1-4]$/u.test(text)) picked = Number(text);
      else if (text === '\r' || text === '\n') picked = permitCursor;
      else if (text === '\x1b[B' || text === '\x1bOB') permitCursor = Math.min(4, permitCursor + 1);
      else if (text === '\x1b[A' || text === '\x1bOA') permitCursor = Math.max(1, permitCursor - 1);
      if (picked !== undefined) permitResolve(picked);
      else if (dialog !== undefined && dialogBuild !== undefined) {
        dialog = dialogBuild();
        paint();
      }
      return;
    }
    for (let i = 0; i < text.length; i += 1) {
      if (text.startsWith('\x1b[200~', i)) {
        pasting = true;
        i += 5;
        continue;
      }
      if (text.startsWith('\x1b[201~', i)) {
        pasting = false;
        i += 5;
        continue;
      }
      const ch = text[i] as string;
      if (ch === '\r' || ch === '\n') {
        if (pasting) typed += '\n';
        else {
          const line = typed;
          typed = '';
          onLine(line);
        }
      } else if (ch === '\x7f' || ch === '\b') typed = typed.slice(0, -1);
      else if (ch === '\x18' && text[i + 1] === '\x13') {
        // Claude Code's own "send now" key (ctrl+x ctrl+s, chat:sendNow): the daemon presses it on a BUSY agent instead of Enter and the real
        // program submits what stands in the box at once. The stand-in submits the box as one message; it cannot cut the running turn short
        // (its turns are not interruptible), so the message is taken in right after the current one.
        i += 1;
        if (typed.trim() !== '') {
          const line = typed;
          typed = '';
          onLine(line);
        }
      } else if (ch === '\x15') typed = '';
      else if (ch === '\x03') process.exit(0);
      else if (ch >= ' ') typed += ch;
    }
    paint();
  });
} else {
  const reader = createInterface({ input: process.stdin });
  reader.on('line', onLine);
  reader.on('close', () => {
    void chain.then(() => sleep(600_000)).then(() => process.exit(0));
  });
}
