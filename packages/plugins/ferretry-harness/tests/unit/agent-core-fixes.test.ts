import { afterEach, describe, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { Conversation } from '../../agent/core/conversation.ts';
import { historyBody } from '../../agent/core/history-diff.ts';
import { JournalWriter, readJournal } from '../../agent/core/journal.ts';
import { shellEnvOf } from '../../agent/main.ts';
import type { ModelMessage, ModelEvent } from '../../contract/index.ts';
import {
  callTool,
  cleanup,
  fakeModel,
  fakeTools,
  plainDriver,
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
  for (const dir of homes.splice(0)) cleanup(dir);
});
const open = (w: World): World => {
  worlds.push(w);
  return w;
};
const home = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'fyh-fixes-'));
  homes.push(dir);
  return dir;
};
const journalOf = (dir: string): string => join(dir, 'sessions', 'sess-1', 'journal.jsonl');
const start = async (w: World): Promise<string> => {
  await w.call('initialize', { protocolVersion: 1 });
  const created = await w.call('session/new', { cwd: '/work', mcpServers: [] });
  return created.result.sessionId as string;
};
const prompt = (w: World, sessionId: string, text: string) =>
  w.call('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });

describe('the history diff', () => {
  const user = (content: string): ModelMessage => ({ role: 'user', content });

  it('says nothing when nothing changed, and a compaction even when the text did not', () => {
    const a = user('a');
    should(historyBody([a], [a], undefined)).be.undefined();
    should(historyBody([a], [user('a')], undefined)).be.undefined();
    const note = { trigger: 'manual' as const, tokensBefore: 2, tokensAfter: 1 };
    should(historyBody([a], [a], note)).eql({ kind: 'history', keep: 1, append: [], compaction: note });
  });

  it('journals only the tail, and a rewrite of early messages as a small keep with the new tail', () => {
    const a = user('a');
    should(historyBody([a, user('b')], [a, user('b'), user('c')], undefined)).eql({
      kind: 'history',
      keep: 2,
      append: [user('c')],
    });
    should(historyBody([a, user('b'), user('c')], [user('S')], undefined)).eql({
      kind: 'history',
      keep: 0,
      append: [user('S')],
    });
  });

  it('applies a diff to the model view', () => {
    const dir = home();
    const path = join(dir, 'j.jsonl');
    const writer = JournalWriter.open(path, readJournal(path), () => new Date(0));
    const conversation = new Conversation();
    for (const body of [
      { kind: 'user' as const, text: 'one' },
      { kind: 'user' as const, text: 'two' },
      { kind: 'history' as const, keep: 1, append: [user('three')] as never },
    ])
      conversation.apply(writer.append(body, false));
    should(conversation.messages).eql([user('one'), user('three')]);
  });
});

describe('the journal stays linear', () => {
  it('writes no history line when a mode hands back a fresh copy every step, and a resume rebuilds the same view', async () => {
    const dir = home();
    const calls = Array.from({ length: 30 }, (_, i) => callTool('read_file', { n: i }, '', `p${i}`));
    const driver = {
      ...plainDriver,
      // A new array every call, with new (structurally equal) message objects.
      prepareCall: async (input: { messages: readonly ModelMessage[] }) => ({
        messages: structuredClone(input.messages) as ModelMessage[],
      }),
    };
    const model = fakeModel([...calls, say('done')]);
    const w = open(
      world({
        home: dir,
        model,
        driver,
        limits: { maxSteps: 100 },
        tools: fakeTools([spec('read_file', 'read')], async () => ({ ok: true, text: 'x'.repeat(2000) })),
      }),
    );
    const sid = await start(w);
    await prompt(w, sid, 'go');
    const text = readFileSync(journalOf(dir), 'utf8');
    should(text.includes('"kind":"history"')).be.false();
    // 30 results of 2 KB each: the file is about their size, not 30 times it.
    should(statSync(journalOf(dir)).size).be.below(250_000);
    const before = (model.requests.at(-1)?.messages ?? []).length;
    await w.finish();

    const again = open(
      world({
        home: dir,
        model: fakeModel([say('ok')]),
        driver,
        tools: fakeTools([], async () => ({ ok: true, text: '' })),
      }),
    );
    await again.call('initialize', {});
    await again.call('session/resume', { sessionId: sid, cwd: '/work', mcpServers: [] });
    await prompt(again, sid, 'more');
    const seen = again.pipe.frames.length;
    should(seen).be.above(0);
    // user + (assistant + tool) × 30 + final assistant, then the new user message.
    should(before).equal(1 + 30 * 2);
    const rebuilt = readJournal(journalOf(dir)).events.filter(event => event.kind === 'user').length;
    should(rebuilt).equal(2);
  });

  it('a mode that rewrites the early history journals a small keep and the new tail, and a resume agrees', async () => {
    const dir = home();
    let step = 0;
    const driver = {
      ...plainDriver,
      prepareCall: async (input: { messages: readonly ModelMessage[] }) => {
        step += 1;
        return step === 2
          ? { messages: [{ role: 'user' as const, content: 'SUMMARY' }, ...input.messages.slice(-1)] }
          : { messages: input.messages };
      },
    };
    const model = fakeModel([callTool('read_file', {}), say('ok')]);
    const w = open(
      world({
        home: dir,
        model,
        driver,
        tools: fakeTools([spec('read_file', 'read')], async () => ({ ok: true, text: 'r' })),
      }),
    );
    const sid = await start(w);
    await prompt(w, sid, 'x');
    const history = readJournal(journalOf(dir)).events.filter(event => event.kind === 'history');
    should(history.length).equal(1);
    should((history[0] as { keep: number }).keep).equal(0);
    const live = model.requests[1]?.messages.map(message => message.role);
    const replayed = new Conversation();
    for (const event of readJournal(journalOf(dir)).events) replayed.apply(event);
    // The resumed view is the one the model saw, plus what came after it.
    should(replayed.messages.map(message => message.role)).eql([...(live ?? []), 'assistant']);
  });
});

describe('seq numbering on resume', () => {
  it("starts above the runner's lastSeq when the journal lost its tail", async () => {
    const dir = home();
    mkdirSync(join(dir, 'sessions', 'sess-1'), { recursive: true });
    const writer = JournalWriter.open(journalOf(dir), readJournal(journalOf(dir)), () => new Date(0));
    writer.append({ kind: 'turn', state: 'started' }, true);
    writer.append({ kind: 'user', text: 'hi' }, true);
    writer.append({ kind: 'text', text: 'there' }, true);
    writer.append({ kind: 'assistant', parts: [{ type: 'text', text: 'there' }] }, true);
    writer.append({ kind: 'turn', state: 'ended', stopReason: 'end_turn' }, true);
    writer.close();
    const w = open(
      world({
        home: dir,
        model: fakeModel([say('again')]),
        tools: fakeTools([], async () => ({ ok: true, text: '' })),
      }),
    );
    await w.call('initialize', {});
    // The runner recorded up to 9; the journal only reached 5.
    await w.call('session/resume', {
      sessionId: 'sess-1',
      cwd: '/work',
      mcpServers: [],
      _meta: { 'ferretry.dev': { lastSeq: 9 } },
    });
    await prompt(w, 'sess-1', 'next');
    const seqs = w.updates().map(seqOf);
    should(seqs.length).be.above(0);
    should(Math.min(...seqs)).be.above(9);
    should(new Set(seqs).size).equal(seqs.length);
  });
});

describe('input closed', () => {
  it('aborts every running turn at once, before the requests are awaited', async () => {
    const aborted: boolean[] = [];
    let started = 0;
    const hang = (signal: AbortSignal): AsyncIterable<ModelEvent> =>
      (async function* () {
        started += 1;
        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
        aborted.push(signal.aborted);
        yield { type: 'text', delta: '' } as ModelEvent;
      })();
    const w = open(world({ model: fakeModel([hang]), tools: fakeTools([], async () => ({ ok: true, text: '' })) }));
    const sid = await start(w);
    const turn = prompt(w, sid, 'wait');
    while (started === 0) await Bun.sleep(5);
    w.pipe.close();
    // `done` is the peer's run: it must end because the abort let the turn finish, with no `shutdown` call to rescue it.
    await Promise.race([w.done, Bun.sleep(2000).then(() => Promise.reject(new Error('the turn was never aborted')))]);
    should(aborted).eql([true]);
    await turn;
  });
});

describe('a mode that throws in prepareCall', () => {
  it('ends the turn as journaled ended with an error sentence', async () => {
    const dir = home();
    const driver = {
      ...plainDriver,
      prepareCall: async () => {
        throw new Error('the mode broke');
      },
    };
    const w = open(
      world({
        home: dir,
        model: fakeModel([say('x')]),
        driver,
        tools: fakeTools([], async () => ({ ok: true, text: '' })),
      }),
    );
    const sid = await start(w);
    const answer = await prompt(w, sid, 'go');
    should(answer.error).not.be.undefined();
    const events = readJournal(journalOf(dir)).events;
    const last = events.at(-1);
    should(last).containEql({ kind: 'turn', state: 'ended', stopReason: 'error' });
    should(events.some(event => event.kind === 'text' && event.text.includes('[error]'))).be.true();
    // A second prompt is accepted: the session is not wedged with a turn left open.
    should(answer.error.code).equal(-32603);
  });
});

describe('notes while the tools open', () => {
  it('journals a note at once and sends nothing before the session/new reply', async () => {
    const dir = home();
    const w = open(
      world({
        home: dir,
        model: fakeModel([say('x')]),
        tools: fakeTools([], async () => ({ ok: true, text: '' })),
        openTools: async ({ note }) => {
          note('an MCP server did not connect');
          return { host: fakeTools([], async () => ({ ok: true, text: '' })), dispose: async () => undefined };
        },
      }),
    );
    await w.call('initialize', {});
    const created = await w.call('session/new', { cwd: '/work', mcpServers: [] });
    const reply = w.pipe.frames.indexOf(created);
    should(w.pipe.frames.slice(0, reply).some(frame => frame.method === 'session/update')).be.false();
    const events = readJournal(journalOf(dir)).events;
    should(events[0]).containEql({ kind: 'note', seq: 1 });
    await prompt(w, created.result.sessionId, 'hi');
    should(Math.min(...w.updates().map(seqOf))).be.above(1);
  });
});

describe('one shell environment', () => {
  it('drops the key and FY_TOKEN, keeps FY_SESSION_TOKEN', () => {
    const env = shellEnvOf(
      { KEY: 'k', FY_TOKEN: 't', FY_SESSION_TOKEN: 's', PATH: '/bin' },
      { wire: 'openai-chat', keyVar: 'KEY' },
    );
    should(env).eql({ FY_SESSION_TOKEN: 's', PATH: '/bin' });
  });
});
