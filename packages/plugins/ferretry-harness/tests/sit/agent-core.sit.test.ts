import { afterEach, describe, it } from 'bun:test';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import should from 'should';

// SIT: the agent core as a real process. A scripted model, a real journal on disk, and a "runner" that is this test: it speaks
// ACP over the child's pipes, answers `session/request_permission`, records every `session/update`, and — for the crash case —
// sends the child SIGKILL while its tool is running and then resumes the session in a NEW process.
const entry = join(dirname(import.meta.path), '..', 'fixtures', 'agent-core-entry.ts');
type Frame = Record<string, any>;

class Runner {
  readonly frames: Frame[] = [];
  readonly proc: Bun.Subprocess<'pipe', 'pipe', 'pipe'>;
  readonly #waiting = new Map<number, (frame: Frame) => void>();
  #next = 1;

  constructor(home: string, script: number) {
    this.proc = Bun.spawn(['bun', entry], {
      env: { ...process.env, FY_AGENT_HOME: home, SCRIPT: String(script) },
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    void this.#read();
  }

  async #read(): Promise<void> {
    let held = '';
    const decoder = new TextDecoder();
    for await (const chunk of this.proc.stdout) {
      held += decoder.decode(chunk, { stream: true });
      for (;;) {
        const feed = held.indexOf('\n');
        if (feed < 0) break;
        const frame = JSON.parse(held.slice(0, feed)) as Frame;
        held = held.slice(feed + 1);
        this.frames.push(frame);
        if (frame.method === 'session/request_permission')
          this.#send({ id: frame.id, result: { outcome: { outcome: 'selected', optionId: 'allow_once' } } });
        else if (frame.method === undefined) this.#waiting.get(frame.id)?.(frame);
      }
    }
  }

  #send(frame: Frame): void {
    this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`);
    this.proc.stdin.flush();
  }

  call(method: string, params: unknown): Promise<Frame> {
    const id = this.#next++;
    return new Promise(resolve => {
      this.#waiting.set(id, resolve);
      this.#send({ id, method, params });
    });
  }

  updates(): Frame[] {
    return this.frames.filter(frame => frame.method === 'session/update').map(frame => frame.params.update as Frame);
  }
}

const homes: string[] = [];
const runners: Runner[] = [];
afterEach(() => {
  for (const runner of runners.splice(0)) runner.proc.kill('SIGKILL');
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});
const script = (home: string, n: number, responses: unknown[][]): void =>
  writeFileSync(join(home, `script-${n}.json`), JSON.stringify({ responses }));
const start = (home: string, n: number): Runner => {
  const runner = new Runner(home, n);
  runners.push(runner);
  return runner;
};
const waitFor = async (check: () => boolean, what: string): Promise<void> => {
  for (let i = 0; i < 400; i += 1) {
    if (check()) return;
    await Bun.sleep(25);
  }
  throw new Error(`timed out waiting for ${what}`);
};
const seq = (update: Frame): number => update._meta['ferretry.dev'].seq;
const usage = { type: 'usage', usage: { input: 3, output: 2, cacheRead: 0, cacheWrite: 0 } };
const text = (delta: string) => ({ type: 'text', delta });
const call = (id: string, name: string, input: unknown) => ({ type: 'tool-call', id, name, input });
const toolUse = (...parts: unknown[]) => ({ type: 'stop', reason: 'tool-use', message: parts });
const end = (answer: string) => ({ type: 'stop', reason: 'end', message: [{ type: 'text', text: answer }] });

describe('agent core (SIT)', () => {
  it('prompt → tool → answer over real pipes, journal first', async () => {
    const home = mkdtempSync(join(tmpdir(), 'fyh-sit-'));
    homes.push(home);
    script(home, 1, [
      [call('p', 'echo', { text: 'hi' }), usage, toolUse(call('p', 'echo', { text: 'hi' }))],
      [text('all done'), usage, end('all done')],
    ]);
    const runner = start(home, 1);
    const init = await runner.call('initialize', { protocolVersion: 1 });
    should(init.result.protocolVersion).equal(1);
    const created = await runner.call('session/new', { cwd: home, mcpServers: [] });
    const sessionId = created.result.sessionId as string;
    const answer = await runner.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'say hi' }] });
    should(answer.result.stopReason).equal('end_turn');
    should(runner.frames.some(frame => frame.method === 'session/request_permission')).equal(true);
    const seqs = runner.updates().map(seq);
    should(new Set(seqs).size).equal(seqs.length);
    // Everything the chat saw is in the journal, with the same numbers.
    const journal = readFileSync(join(home, 'sessions', sessionId, 'journal.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line) as Frame);
    for (const number of seqs) should(journal.some(event => event.seq === number)).equal(true);
    should(journal.at(-1)).containEql({ kind: 'turn', state: 'ended', stopReason: 'end_turn' });
  });

  it('kill -9 mid-tool, then resume: no duplicate entries, the tool is interrupted and never re-run, the next prompt has full context', async () => {
    const home = mkdtempSync(join(tmpdir(), 'fyh-sit-'));
    homes.push(home);
    script(home, 1, [
      [call('p', 'echo', {}), usage, toolUse(call('p', 'echo', {}))],
      [text('first done'), usage, end('first done')],
      [
        text('running it '),
        call('q', 'slow', {}),
        usage,
        toolUse({ type: 'text', text: 'running it ' }, call('q', 'slow', {})),
      ],
    ]);
    script(home, 2, [[text('recovered'), usage, end('recovered')]]);

    const before = start(home, 1);
    await before.call('initialize', { protocolVersion: 1 });
    const sessionId = (await before.call('session/new', { cwd: home, mcpServers: [] })).result.sessionId as string;
    await before.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'first' }] });
    // The second turn never answers: its tool is running when the process is killed.
    void before.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'second' }] });
    const slowLog = join(home, 'slow.log');
    await waitFor(() => existsSync(slowLog), 'the slow tool to start');
    // The first turn's echo and this turn's slow tool have each announced 'in progress' to the runner.
    await waitFor(
      () => before.updates().filter(update => update.status === 'in_progress').length === 2,
      'the slow tool start to reach the runner',
    );
    before.proc.kill('SIGKILL');
    await before.proc.exited;
    const recorded = before.updates().map(seq);
    const lastSeq = Math.max(...recorded);
    // A half-written line, as a kill in the middle of a write leaves.
    appendFileSync(join(home, 'sessions', sessionId, 'journal.jsonl'), '{"seq":999,"at":"x","kind":"tex');

    const after = start(home, 2);
    await after.call('initialize', { protocolVersion: 1 });
    const resumed = await after.call('session/resume', {
      sessionId,
      cwd: home,
      mcpServers: [],
      _meta: { 'ferretry.dev': { lastSeq } },
    });
    should(resumed.result).eql({});
    await Bun.sleep(150);
    // Nothing the runner already had is sent again; what is new is exactly the interrupted result.
    const replay = after.updates();
    should(replay.map(seq).every(number => number > lastSeq)).equal(true);
    should(replay.map(update => update.sessionUpdate)).eql(['tool_call_update']);
    should(replay[0]).containEql({ status: 'failed', rawOutput: 'interrupted — result unknown' });
    // The slow tool was started once, by the first process, and never by the second.
    should(readFileSync(slowLog, 'utf8')).equal('started\n');

    const answer = await after.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'carry on' }] });
    should(answer.result.stopReason).equal('end_turn');
    const requests = readFileSync(join(home, 'requests.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line) as { messages: Frame[] });
    const resumedRequest = requests
      .at(-1)
      ?.messages.map(message =>
        message.role === 'tool'
          ? `tool:${message.text}`
          : message.role === 'user'
            ? `user:${message.content}`
            : `assistant:${message.parts.map((part: Frame) => (part.type === 'text' ? part.text : '')).join('')}`,
      );
    should(resumedRequest).eql([
      'user:first',
      'assistant:',
      'tool:echoed',
      'assistant:first done',
      'user:second',
      'assistant:running it ',
      'tool:interrupted — result unknown',
      'user:carry on',
    ]);
    // One journal, one numbering, no gaps or repeats, and the torn line is gone.
    const numbers = readFileSync(join(home, 'sessions', sessionId, 'journal.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(line => (JSON.parse(line) as Frame).seq as number);
    should(numbers).eql(numbers.map((_, index) => index + 1));
  });
});
