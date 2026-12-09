import { afterEach, describe, it } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { JournalWriter, readJournal } from '../../agent/core/journal.ts';
import type { EventBody } from '../../agent/core/events.ts';
import type { ModelMessage } from '../../contract/index.ts';
import { INTERRUPTED_RESULT, NOT_RUN_RESULT } from '../../agent/core/conversation.ts';
import {
  callTool,
  cleanup,
  fakeModel,
  fakeTools,
  type Frame,
  say,
  seqOf,
  spec,
  world,
  type World,
} from '../support/agent-world.ts';

const worlds: World[] = [];
const homes: string[] = [];
afterEach(async () => {
  for (const w of worlds.splice(0)) await w.finish().catch(() => undefined);
  for (const home of homes.splice(0)) cleanup(home);
});
const home = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'fyh-resume-'));
  homes.push(dir);
  return dir;
};
const journalOf = (dir: string): string => join(dir, 'sessions', 'sess-1', 'journal.jsonl');
const show = (message: ModelMessage): string =>
  message.role === 'tool'
    ? `tool:${message.text}`
    : message.role === 'user'
      ? `user:${typeof message.content === 'string' ? message.content : ''}`
      : `assistant:${message.parts.map(part => (part.type === 'text' ? part.text : '')).join('')}`;
const idle = (): Promise<void> => Bun.sleep(30);

/** Writes the journal a crashed agent leaves: a finished turn, then a second turn cut off while `bash` was running. */
function crashedJournal(dir: string, extra: readonly EventBody[] = []): void {
  mkdirSync(join(dir, 'sessions', 'sess-1'), { recursive: true });
  const writer = JournalWriter.open(journalOf(dir), readJournal(journalOf(dir)), () => new Date(Date.UTC(2026, 11, 8)));
  const bash = { id: 'c1', name: 'bash', input: { command: 'make' } };
  const tc = (call: { id: string; name: string; input: unknown }) => ({ type: 'tool-call' as const, ...call });
  const bodies: EventBody[] = [
    { kind: 'turn', state: 'started' },
    { kind: 'user', text: 'first' },
    { kind: 'text', text: 'one' },
    { kind: 'assistant', parts: [{ type: 'text', text: 'one' }] },
    { kind: 'turn', state: 'ended', stopReason: 'end_turn' },
    { kind: 'turn', state: 'started' },
    { kind: 'user', text: 'build it' },
    { kind: 'assistant', parts: [tc(bash), tc({ id: 'c2', name: 'bash', input: { command: 'test' } })] },
    { kind: 'tool-call', id: 'c1', name: 'bash', toolKind: 'execute', title: 'bash: make', input: bash.input },
    { kind: 'tool-start', id: 'c1' },
    ...extra,
  ];
  for (const body of bodies) writer.append(body, true);
  writer.close();
}

const tools = (): ReturnType<typeof fakeTools> =>
  fakeTools([spec('bash', 'execute')], async () => ({ ok: true, text: 'RAN' }));

describe('session/resume', () => {
  it('closes a started tool as interrupted and a never-started one as not run, and runs neither', async () => {
    const dir = home();
    crashedJournal(dir);
    const host = tools();
    const w = world({ home: dir, model: fakeModel([say('ok')]), tools: host });
    worlds.push(w);
    await w.call('initialize', {});
    const resumed = await w.call('session/resume', {
      sessionId: 'sess-1',
      cwd: '/work',
      mcpServers: [],
      _meta: { 'ferretry.dev': { lastSeq: 10 } },
    });
    should(resumed.result).eql({});
    await idle();
    should(host.calls).eql([]);
    const updates = w.updates();
    // Only what the runner had not recorded (seq > 10): c1's result, then c2's row and result.
    should(updates.map(seqOf)).eql([11, 12, 13]);
    should(updates.map(update => update.sessionUpdate)).eql(['tool_call_update', 'tool_call', 'tool_call_update']);
    should(updates[0]?.rawOutput).equal(INTERRUPTED_RESULT);
    should(updates[2]?.rawOutput).equal(NOT_RUN_RESULT);
    should(updates[0]?.status).equal('failed');
  });

  it('sends the replay AFTER the resume response, never before it', async () => {
    const dir = home();
    crashedJournal(dir);
    const w = world({ home: dir, model: fakeModel([say('ok')]), tools: tools() });
    worlds.push(w);
    await w.call('initialize', {});
    await w.call('session/resume', {
      sessionId: 'sess-1',
      cwd: '/work',
      mcpServers: [],
      _meta: { 'ferretry.dev': { lastSeq: 0 } },
    });
    await idle();
    const order = w.pipe.frames.map(frame => (frame.method === 'session/update' ? 'update' : 'response'));
    should(order[1]).equal('response'); // [0] is initialize's
    should(order.slice(2).every(kind => kind === 'update')).equal(true);
    // lastSeq 0: every event that has an update, once each.
    const seqs = w.updates().map(seqOf);
    should(new Set(seqs).size).equal(seqs.length);
    should(seqs[0]).equal(2); // seq 1 is the turn marker, which has no update
  });

  it('re-sends nothing the runner has, and nothing at all when it sent no lastSeq (but the closing events are new)', async () => {
    const dir = home();
    crashedJournal(dir);
    const w = world({ home: dir, model: fakeModel([say('ok')]), tools: tools() });
    worlds.push(w);
    await w.call('initialize', {});
    await w.call('session/resume', { sessionId: 'sess-1', cwd: '/work', mcpServers: [] });
    await idle();
    should(w.updates().map(update => update.toolCallId ?? update.sessionUpdate)).eql(['c1', 'c2', 'c2']);
  });

  it('gives the next prompt the full context, including the interrupted result, and numbers on above the runner last seq', async () => {
    const dir = home();
    crashedJournal(dir);
    const model = fakeModel([say('recovered')]);
    const w = world({ home: dir, model, tools: tools() });
    worlds.push(w);
    await w.call('initialize', {});
    await w.call('session/resume', {
      sessionId: 'sess-1',
      cwd: '/work',
      mcpServers: [],
      _meta: { 'ferretry.dev': { lastSeq: 100 } },
    });
    const answer = await w.call('session/prompt', {
      sessionId: 'sess-1',
      prompt: [{ type: 'text', text: 'continue' }],
    });
    should(answer.result.stopReason).equal('end_turn');
    const seen = model.requests[0]?.messages.map(show);
    should(seen).eql([
      'user:first',
      'assistant:one',
      'user:build it',
      'assistant:',
      `tool:${INTERRUPTED_RESULT}`,
      `tool:${NOT_RUN_RESULT}`,
      'user:continue',
    ]);
    // The journal ends at 10 but the runner recorded up to 100: what is new is numbered above 100, never reusing a seq it holds.
    const all = readJournal(journalOf(dir)).events.map(event => event.seq);
    const old = all.filter(seq => seq <= 100);
    should(old).eql(old.map((_, index) => index + 1));
    const fresh = all.filter(seq => seq > 100);
    should(fresh.length).be.above(0);
    should(fresh).eql(fresh.map((_, index) => 101 + index));
  });

  it('drops a torn last line, says so on stderr, and goes on from the last good event', async () => {
    const dir = home();
    crashedJournal(dir);
    appendFileSync(journalOf(dir), '{"seq":11,"at":"x","kind":"tool-res');
    const w = world({ home: dir, model: fakeModel([say('ok')]), tools: tools() });
    worlds.push(w);
    await w.call('initialize', {});
    await w.call('session/resume', { sessionId: 'sess-1', cwd: '/work', mcpServers: [] });
    await idle();
    should(w.pipe.stderr.join('\n')).containEql('1 damaged or torn line(s) dropped');
    const read = readJournal(journalOf(dir));
    should(read.dropped).equal(0);
    should(read.events.map(event => event.seq)).eql(read.events.map((_, index) => index + 1));
  });

  it('does not close a tool that already has its result, and resuming twice adds nothing the second time', async () => {
    const dir = home();
    crashedJournal(dir, [
      { kind: 'tool-result', id: 'c1', ok: true, text: 'built' },
      { kind: 'tool-result', id: 'c2', ok: true, text: 'tested' },
      { kind: 'assistant', parts: [{ type: 'text', text: 'done' }] },
      { kind: 'turn', state: 'ended', stopReason: 'end_turn' },
    ]);
    const before = readJournal(journalOf(dir)).events.length;
    const w = world({ home: dir, model: fakeModel([say('ok')]), tools: tools() });
    worlds.push(w);
    await w.call('initialize', {});
    await w.call('session/resume', { sessionId: 'sess-1', cwd: '/work', mcpServers: [] });
    await idle();
    should(readJournal(journalOf(dir)).events.length).equal(before);
    should(w.updates().length).equal(0);
  });

  it('refuses a session with no journal', async () => {
    const w = world({ home: home(), model: fakeModel([say('ok')]), tools: tools() });
    worlds.push(w);
    const answer: Frame = await w.call('session/resume', { sessionId: 'ghost', cwd: '/work', mcpServers: [] });
    should(answer.error.code).equal(-32002);
  });

  it("after a live turn, a resume with the runner's lastSeq replays only the rest", async () => {
    const dir = home();
    const first = world({
      home: dir,
      model: fakeModel([callTool('bash', { command: 'ls' }), say('done')]),
      tools: tools(),
    });
    await first.call('initialize', {});
    const created = await first.call('session/new', { cwd: '/work', mcpServers: [] });
    const sid = created.result.sessionId as string;
    await first.call('session/prompt', { sessionId: sid, prompt: [{ type: 'text', text: 'go' }] });
    const seen = first.updates().map(seqOf);
    await first.finish();
    const lastSeq = seen[Math.floor(seen.length / 2)] as number;
    const second = world({ home: dir, model: fakeModel([say('x')]), tools: tools() });
    worlds.push(second);
    await second.call('initialize', {});
    await second.call('session/resume', {
      sessionId: sid,
      cwd: '/work',
      mcpServers: [],
      _meta: { 'ferretry.dev': { lastSeq } },
    });
    await idle();
    should(second.updates().map(seqOf)).eql(seen.filter(seq => seq > lastSeq));
  });
});
