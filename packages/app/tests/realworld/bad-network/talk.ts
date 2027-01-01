/**
 * THE TALKING FERRET (F8056/F8057, PR 1): a ferret a person can SEND to and whose reply lines the rig writes itself, so the
 * chat rows (a send's bubble and receipts; a reply's time and bytes) are measured on the REAL daemon and the REAL app.
 *
 * Nothing on the daemon's side is faked except the one program a ferret runs in its pane:
 *   - the ferret is a record in the sandbox home; it is STARTED by the daemon's own resume route, in the daemon's own private
 *     tmux server (its own socket under the sandbox home, never the owner's tmux);
 *   - the program it runs is `fake-claude.sh` (a test-only `claude` stand-in, first on the launch PATH as the daemon's
 *     test-mode guard demands): it prints a ready prompt and records every typed line as a user message;
 *   - its REPLY lines are appended by this file, as the harness writes them (`assistant` records of Claude's JSONL format) to
 *     the very transcript the daemon proved for the ferret (the real claude-code locator finds it: conversation.json + the
 *     encoded project folder), and the daemon's reader renders, masks and serves them as it serves any transcript.
 * No harness hook is involved; the daemon reads the file as it does for any ferret.
 */
import { appendFileSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { chmod, copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The talking ferret's id: the shape `fy` mints (`<time>-<random>`). */
export const TALK_FERRET = 'mwbn0003-5e55c4ee';
/** The synthetic secret name the talking ferret's login names (its value is invented and goes nowhere). */
const TALK_SECRET = 'BN_TALK_TOKEN';
const AT = '2026-12-02T10:00:00.000Z';

/** The program names a ferret's pane and the daemon's launch checks need on the fake PATH (each resolved once, on the real PATH). */
const TOOLS = [
  'mv',
  'tmux',
  // A picture of a ferret is served once git has said that it is not ignored.
  'git',
  'sh',
  'sed',
  'cat',
  'date',
  'mkdir',
  'sleep',
  'env',
  'tr',
  'head',
  'dd',
  'stty',
  'which',
] as const;

/** Where the talking ferret works: a sibling of the daemon's state home (a ferret never starts inside it). */
const workFolder = (home: string): string => join(home, '..', 'work-talk');

/**
 * Writes the talking ferret and the configuration that lets the daemon start it: its record (interactive, stopped), the token
 * document a daemon holds beside any ferret, and a login → profile → runtime chain with a synthetic secret. The login names a
 * secret, so the owner confirms it once the daemon is up (`confirmTalkLogin`), as at the machine. Agenda stays on (`work: on`);
 * the GitHub-accounts, pulls and shells plugins are turned OFF, because a ferret launch with the first of them on is refused
 * when no GitHub client exists in the sandbox.
 */
export const plantTalk = async (home: string, others: readonly string[] = []): Promise<void> => {
  const put = async (relative: string, text: string): Promise<void> => {
    const file = join(home, relative);
    await mkdir(join(file, '..'), { recursive: true, mode: 0o700 });
    await writeFile(file, text, { mode: 0o600 });
  };
  const work = workFolder(home);
  await mkdir(work, { recursive: true, mode: 0o700 });
  for (const [at, id] of [TALK_FERRET, ...others].entries())
    await put(
      `state/ferrets/${id}/ferret.json`,
      `${JSON.stringify({
        format: 1,
        id,
        name: at === 0 ? 'Tal' : `Writer${String(at)}`,
        role: 'lead',
        mode: 'interactive',
        harness: 'claude-code',
        runner: 'tmux',
        runtime: 'claude-default',
        folder: work,
        state: 'stopped',
        createdAt: AT,
        stateAt: AT,
      })}\n`,
    );
  await put('state/ferrets/tokens.json', `${JSON.stringify({ format: 1, tokens: [] })}\n`);
  await put(
    'config/plugins.yaml',
    'work: on\nplugins:\n  git-accounts: off\n  pulls: off\n  shells: off\n  ferretry-harness: off\n',
  );
  await put('config/runtimes.yaml', 'defaultRuntime: claude-default\nautoResume: false\n');
  await put('config/harness-claude-code.yaml', 'permissionMode: auto\nchannels: false\n');
  await put(
    'config/logins/talk.yaml',
    `harness: claude-code\nstore: environment\nenv:\n  ANTHROPIC_AUTH_TOKEN: \${secret:${TALK_SECRET}}\n`,
  );
  await put('config/profiles/plain.yaml', 'contents: []\n');
  await put('config/runtimes/claude-default.yaml', 'login: talk\nprofile: plain\n');
};

/** One daemon call as the owner at the machine. */
export type AdminCall = (method: string, path: string, body?: unknown) => Promise<{ status: number; text: string }>;

/** Stores the synthetic secret and confirms the held login, profile and runtime, as the owner would at the machine. */
export const confirmTalkLogin = async (admin: AdminCall): Promise<void> => {
  const stored = await admin('POST', '/v1/secrets', { name: TALK_SECRET, value: 'synthetic-talk-token-not-a-secret' });
  if (stored.status !== 200) throw new Error(`storing the talking ferret's synthetic secret answered ${stored.status}`);
  const status = await admin('GET', '/v1/config/status');
  const pending = (JSON.parse(status.text) as { pending?: { path: string; etag: string }[] }).pending ?? [];
  for (const held of pending.filter(item => /^(?:logins|profiles|runtimes)\//u.test(item.path))) {
    const confirmed = await admin('POST', '/v1/config/confirm', { path: held.path, etag: held.etag });
    if (confirmed.status !== 200) throw new Error(`confirming ${held.path} answered ${confirmed.status}`);
  }
};

/** The fake harness folder: a `claude` stand-in and the few tools it and the daemon's launch checks use, and nothing else. */
export interface FakeHarness {
  readonly dir: string;
  /** The real `tmux` the folder links to (so the private server can be ended by its own socket). */
  readonly tmux: string;
  /** Runs `work` with the daemon's PATH set to ONLY this folder (the guard wants the fake first and a PATH it can search completely). */
  withPath<T>(work: () => Promise<T>): Promise<T>;
  remove(): Promise<void>;
}

/** Builds the fake harness folder. Resolved on the real PATH before anything changes it. */
export const fakeHarness = async (): Promise<FakeHarness> => {
  const dir = await mkdtemp(join(tmpdir(), 'fy-bn-harness-'));
  let tmux = '';
  for (const tool of TOOLS) {
    const found = tool === 'which' ? (Bun.which('which') ?? '/usr/bin/which') : Bun.which(tool);
    if (found === null) {
      if (tool === 'which') continue;
      throw new Error(`the talking ferret needs ${tool} on the PATH`);
    }
    if (tool === 'tmux') tmux = found;
    await symlink(found, join(dir, tool));
  }
  await copyFile(new URL('./fake-claude.sh', import.meta.url).pathname, join(dir, 'claude'));
  await chmod(join(dir, 'claude'), 0o755);
  let busy = 0;
  let saved: string | undefined;
  return {
    dir,
    tmux,
    withPath: async work => {
      // Several overlapping uses share ONE saved PATH: the first in saves it, the last out puts it back.
      if (busy === 0) saved = process.env.PATH;
      busy += 1;
      process.env.PATH = dir;
      try {
        return await work();
      } finally {
        busy -= 1;
        if (busy === 0) {
          if (saved === undefined) delete process.env.PATH;
          else process.env.PATH = saved;
        }
      }
    },
    remove: () => rm(dir, { recursive: true, force: true }),
  };
};

/** Claude's own spelling of a working folder as a project-folder name (every other character a dash). */
const projectFolder = (cwd: string): string => cwd.replaceAll(/[^a-zA-Z0-9]/gu, '-');

/** A reply of `text`, as the harness writes it: one `assistant` record with one text block. */
const assistantRecord = (session: string, uuid: string, parent: string | null, text: string): string =>
  JSON.stringify({
    type: 'assistant',
    sessionId: session,
    uuid,
    parentUuid: parent,
    timestamp: new Date().toISOString(),
    message: { id: `msg-${uuid}`, role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text }] },
  });

/** About `bytes` characters of plain words that carry no secret, led by `lead` and ended by `end`. */
export const wordsOf = (bytes: number, lead: string, end: string): string => {
  const filler = 'the build is green and the canary holds while the owner reads this line of the ferret ';
  let text = `${lead} `;
  while (text.length < bytes - end.length - 1) text += filler;
  return `${text.slice(0, Math.max(lead.length + 1, bytes - end.length - 1))} ${end}`;
};

const WORDS = 'water bed path seed stone north shade wall gate early rain root plan row tool house step line count value return const when first after until'.split(' ');
/** Text that packs about as well as a real file: words and numbers in an order that never repeats, a line break now and then. */
export const madeUpText = (bytes: number, seed: number): string => {
  let state = (seed * 2654435761) % 4294967296;
  let text = '';
  while (text.length < bytes) {
    state = (state * 1664525 + 1013904223) % 4294967296;
    text += `${WORDS[Math.floor(state / 65536) % WORDS.length]!}${state % 5 === 0 ? String(state % 9973) : ''}${state % 11 === 0 ? '\n' : ' '}`;
  }
  return text.slice(0, bytes);
};

/**
 * The transcript the daemon proved for the talking ferret. Its place is read from the ferret's own conversation record in
 * the SANDBOX home (never any other home), exactly as the claude-code locator reads it.
 */
export class TalkTranscript {
  #serial = 0;
  #last: string | null = null;
  #file: string | undefined;
  constructor(
    private readonly home: string,
    private readonly ferret: string = TALK_FERRET,
  ) {}

  /** The transcript file: `<agent home>/projects/<encoded cwd>/<conversation>.jsonl`, once the ferret has a conversation. */
  file(): string {
    if (this.#file !== undefined) return this.#file;
    const agentHome = join(this.home, 'state', 'claude-code', 'agent-homes', this.ferret);
    const identity = JSON.parse(readFileSync(join(agentHome, 'conversation.json'), 'utf8')) as {
      id: string;
      cwd: string;
    };
    const folder = join(agentHome, 'projects', projectFolder(identity.cwd));
    mkdirSync(folder, { recursive: true });
    this.#file = join(folder, `${identity.id}.jsonl`);
    return this.#file;
  }

  /** The conversation id the records name. */
  session(): string {
    return (
      this.file()
        .split('/')
        .pop()
        ?.replace(/\.jsonl$/u, '') ?? ''
    );
  }

  /** Appends `texts` as assistant records, one write each, and returns the bytes written (the host clock is the caller's t0). */
  append(texts: readonly string[]): number {
    let written = 0;
    for (const text of texts) {
      this.#serial += 1;
      const uuid = `bn-${Date.now().toString(36)}-${this.#serial}`;
      const line = `${assistantRecord(this.session(), uuid, this.#last, text)}\n`;
      appendFileSync(this.file(), line);
      this.#last = uuid;
      written += Buffer.byteLength(line);
    }
    return written;
  }

  /**
   * Appends `steps` steps of one long turn, as the harness writes them: one sentence, a command, and what the command said, three records a
   * step. The steps before now lie `apartMs` from each other, the last one ends now.
   */
  appendWork(steps: number, apartMs: number, sentence: (step: number) => string): void {
    const began = Date.now() - steps * apartMs;
    for (let from = 0; from < steps; from += 200) {
      const lines: string[] = [];
      for (let step = from; step < Math.min(from + 200, steps); step += 1) {
        this.#serial += 1;
        const name = `bn-${began.toString(36)}-${String(this.#serial)}`;
        const use = `toolu_${name.replaceAll('-', '')}`;
        const record = (type: 'assistant' | 'user', part: string, message: object): void => {
          const uuid = `${name}-${part}`;
          const timestamp = new Date(began + step * apartMs).toISOString();
          lines.push(JSON.stringify({ type, sessionId: this.session(), uuid, parentUuid: this.#last, timestamp, message }));
          this.#last = uuid;
        };
        const said = (content: object): object => ({ id: `msg-${name}`, role: 'assistant', stop_reason: 'tool_use', content: [content] });
        record('assistant', 'a', said({ type: 'text', text: sentence(step) }));
        const input = { command: `rg -n "bed ${String(step)}" garden | head -20`, description: 'Look for the bed' };
        record('assistant', 'b', said({ type: 'tool_use', id: use, name: 'Bash', input }));
        const content = Array.from({ length: 12 }, (_, line) => `garden/bed-${String(step)}.md:${String(line)}: watered before sunrise`).join('\n');
        record('user', 'c', { role: 'user', content: [{ type: 'tool_result', tool_use_id: use, content }] });
      }
      appendFileSync(this.file(), `${lines.join('\n')}\n`);
    }
  }

  /** Appends `many` written files as a harness tells them: the call with the whole text of the file, and one short line that it was written. */
  appendFiles(many: number, bytes: number, said = 'File created.'): void {
    for (let at = 0; at < many; at += 1) {
      this.#serial += 1;
      const name = `bn-${Date.now().toString(36)}-${String(this.#serial)}`;
      const use = `toolu_${name.replaceAll('-', '')}`;
      const write = (type: 'assistant' | 'user', part: string, message: object): void => {
        const record = { type, sessionId: this.session(), uuid: `${name}-${part}`, parentUuid: this.#last, timestamp: new Date().toISOString(), message };
        appendFileSync(this.file(), `${JSON.stringify(record)}\n`);
        this.#last = record.uuid;
      };
      const input = { file_path: `garden/plan-${String(this.#serial)}.ts`, content: madeUpText(bytes, this.#serial) };
      write('assistant', 'b', { id: `msg-${name}`, role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: use, name: 'Write', input }] });
      write('user', 'c', { role: 'user', content: [{ type: 'tool_result', tool_use_id: use, content: said }] });
    }
  }

  /** One step of a ferret at work, as it happens: a sentence and a command are written, and what the command said comes `commandMs` later. */
  async step(sentence: string, commandMs: number): Promise<void> {
    this.#serial += 1;
    const name = `bn-${Date.now().toString(36)}-${String(this.#serial)}`;
    const use = `toolu_${name.replaceAll('-', '')}`;
    const write = (type: 'assistant' | 'user', part: string, message: object): void => {
      const record = { type, sessionId: this.session(), uuid: `${name}-${part}`, parentUuid: this.#last, timestamp: new Date().toISOString(), message };
      appendFileSync(this.file(), `${JSON.stringify(record)}\n`);
      this.#last = record.uuid;
    };
    const said = (content: object): object => ({ id: `msg-${name}`, role: 'assistant', stop_reason: 'tool_use', content: [content] });
    write('assistant', 'a', said({ type: 'text', text: sentence }));
    write('assistant', 'b', said({ type: 'tool_use', id: use, name: 'Bash', input: { command: 'rg -n "bed" garden | head -40', description: 'Look for the bed' } }));
    await new Promise(resolve => setTimeout(resolve, commandMs));
    const content = Array.from({ length: 40 }, (_, line) => `garden/bed.md:${String(line)}: ${sentence}`).join('\n');
    write('user', 'c', { role: 'user', content: [{ type: 'tool_result', tool_use_id: use, content }] });
  }

  /** Appends `texts` as the OWNER's messages (one `user` record each), in the same chain as the replies. */
  appendOwner(texts: readonly string[]): number {
    let written = 0;
    for (const text of texts) {
      this.#serial += 1;
      const uuid = `bn-${Date.now().toString(36)}-${this.#serial}`;
      const line = `${JSON.stringify({
        type: 'user',
        sessionId: this.session(),
        uuid,
        parentUuid: this.#last,
        timestamp: new Date().toISOString(),
        message: { role: 'user', content: text },
      })}\n`;
      appendFileSync(this.file(), line);
      this.#last = uuid;
      written += Buffer.byteLength(line);
    }
    return written;
  }

  /** The file's size now. */
  size(): number {
    return statSync(this.file()).size;
  }
}
