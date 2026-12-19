import { afterEach, describe, it } from 'bun:test';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { Conversation, INTERRUPTED_RESULT, NOT_RUN_RESULT } from '../../agent/core/conversation.ts';
import type { EventBody } from '../../agent/core/events.ts';
import { JournalWriter, readJournal } from '../../agent/core/journal.ts';
import { updateOf } from '../../agent/core/updates.ts';

const dirs: string[] = [];
const fresh = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'fyh-journal-'));
  dirs.push(dir);
  return join(dir, 'sessions', 's', 'journal.jsonl');
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const clock = (): Date => new Date(Date.UTC(2026, 11, 8));

describe('the journal file', () => {
  it('numbers events from 1 and reads them back whole', () => {
    const path = fresh();
    const writer = JournalWriter.open(path, readJournal(path), clock);
    writer.append({ kind: 'user', text: 'hi' }, false);
    writer.append({ kind: 'tool-start', id: 'c' }, true);
    writer.close();
    const read = readJournal(path);
    should(read.events.map(event => event.seq)).eql([1, 2]);
    should(read.dropped).equal(0);
  });

  it('drops and counts a torn last line, cuts it off, and the next append starts a clean line', () => {
    const path = fresh();
    const writer = JournalWriter.open(path, readJournal(path), clock);
    writer.append({ kind: 'user', text: 'one' }, true);
    writer.close();
    appendFileSync(path, '{"seq":2,"at":"x","kind":"user","te');
    const read = readJournal(path);
    should(read.events.length).equal(1);
    should(read.dropped).equal(1);
    const again = JournalWriter.open(path, read, clock);
    should(again.lastSeq).equal(1);
    again.append({ kind: 'user', text: 'two' }, true);
    again.close();
    const after = readJournal(path);
    should(after.events.map(event => event.seq)).eql([1, 2]);
    should(after.dropped).equal(0);
    should(readFileSync(path, 'utf8').split('\n').filter(Boolean).length).equal(2);
  });

  it('treats a complete JSON line with no newline as torn: it was never emitted', () => {
    const path = fresh();
    const writer = JournalWriter.open(path, readJournal(path), clock);
    writer.append({ kind: 'user', text: 'one' }, true);
    writer.close();
    appendFileSync(path, JSON.stringify({ seq: 2, at: 'x', kind: 'user', text: 'two' }));
    should(readJournal(path).events.length).equal(1);
  });

  it('skips a damaged or out-of-order middle line and keeps the rest', () => {
    const path = fresh();
    const writer = JournalWriter.open(path, readJournal(path), clock);
    writer.close();
    const ok = (seq: number): string => `${JSON.stringify({ seq, at: 'x', kind: 'user', text: String(seq) })}\n`;
    writeFileSync(path, `${ok(1)}not json\n${ok(2)}${ok(2)}${ok(3)}`);
    const read = readJournal(path);
    should(read.events.map(event => event.seq)).eql([1, 2, 3]);
    should(read.dropped).equal(2);
  });
});

describe('what a journal adds up to', () => {
  const build = (bodies: Parameters<JournalWriter['append']>[0][]): Conversation => {
    const path = fresh();
    const writer = JournalWriter.open(path, readJournal(path), clock);
    const conversation = new Conversation();
    for (const body of bodies) conversation.apply(writer.append(body, false));
    writer.close();
    return conversation;
  };
  const call = { id: 'c1', name: 'bash', input: { command: 'ls' } };
  const tc = (call: { id: string; name: string; input: unknown }) => ({ type: 'tool-call' as const, ...call });

  it('closes a started tool as interrupted and a never-started one as not run, never running either', () => {
    const conversation = build([
      { kind: 'turn', state: 'started' },
      { kind: 'user', text: 'go' },
      {
        kind: 'assistant',
        parts: [tc(call), tc({ id: 'c2', name: 'bash', input: {} }), tc({ id: 'c3', name: 'bash', input: {} })],
      },
      { kind: 'tool-call', id: 'c1', name: 'bash', toolKind: 'execute', title: 'bash', input: {} },
      { kind: 'tool-start', id: 'c1' },
      { kind: 'tool-call', id: 'c2', name: 'bash', toolKind: 'execute', title: 'bash', input: {} },
    ]);
    const closing = conversation.closing(c => c.name);
    const results = closing.filter(body => body.kind === 'tool-result');
    should(results.map(body => (body as { text: string }).text)).eql([
      INTERRUPTED_RESULT,
      NOT_RUN_RESULT,
      NOT_RUN_RESULT,
    ]);
    // c3 was never announced: it is announced first so the chat has a row for it.
    should(closing.filter(body => body.kind === 'tool-call').map(body => (body as { id: string }).id)).eql(['c3']);
    should(closing.at(-1)).eql({ kind: 'turn', state: 'ended', stopReason: 'cancelled', interrupted: true });
  });

  it('keeps every call matched by a result in the model view once the closing events are applied', () => {
    const path = fresh();
    const writer = JournalWriter.open(path, readJournal(path), clock);
    const conversation = new Conversation();
    const bodies: EventBody[] = [
      { kind: 'user', text: 'go' },
      { kind: 'assistant', parts: [tc(call)], stop: 'tool-use' },
      { kind: 'tool-start', id: 'c1' },
    ];
    for (const body of bodies) conversation.apply(writer.append(body, false));
    for (const body of conversation.closing(c => c.name)) conversation.apply(writer.append(body, false));
    const roles = conversation.messages.map(message => message.role);
    should(roles).eql(['user', 'assistant', 'tool']);
    should(conversation.unfinished().length).equal(0);
    should(conversation.turnOpen).equal(false);
  });

  it('restores the model view a mode replaced', () => {
    const conversation = build([
      { kind: 'user', text: 'old' },
      { kind: 'history', keep: 0, append: [{ role: 'user', content: 'summary' }] },
      { kind: 'user', text: 'new' },
    ]);
    should(conversation.messages).eql([
      { role: 'user', content: 'summary' },
      { role: 'user', content: 'new' },
    ]);
  });
});

describe('journal event → update', () => {
  it('puts the seq on every update under the harness namespace and sends nothing for bookkeeping events', () => {
    const at = 'x';
    should(updateOf({ seq: 7, at, kind: 'text', text: 'hi' })).eql({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'hi' },
      _meta: { 'ferretry.dev': { seq: 7 } },
    });
    should(updateOf({ seq: 8, at, kind: 'assistant', parts: [] })).equal(undefined);
    should(updateOf({ seq: 9, at, kind: 'turn', state: 'ended' })).equal(undefined);
    // No window known: no usage_update (a made-up size would show a wrong percentage).
    should(updateOf({ seq: 10, at, kind: 'usage', inputTokens: 1, outputTokens: 1, used: 5 })).equal(undefined);
    should(updateOf({ seq: 11, at, kind: 'usage', inputTokens: 1, outputTokens: 1, used: 5, size: 50 })).containEql({
      sessionUpdate: 'usage_update',
      used: 5,
      size: 50,
    });
  });

  it('carries an MCP App on the tool result and bounds a huge output', () => {
    const app = { server: 's', tool: 't', resourceUri: 'ui://x', sha256: 'a'.repeat(64), bytes: 1 };
    const update = updateOf({
      seq: 3,
      at: 'x',
      kind: 'tool-result',
      id: 'c',
      ok: true,
      text: 'y'.repeat(100_000),
      app,
    });
    if (update === undefined) throw new Error('no update');
    should((update._meta as Record<string, { app: unknown }>)['ferretry.dev']?.app).eql(app);
    should((update.rawOutput as string).length).be.below(33_000);
  });
});
