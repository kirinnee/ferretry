import { expect, test } from 'bun:test';
import { ConversationProjection } from '../../../../app/chat/conversation-projection.ts';
import { conversationEntries, type ChatLogRow } from '../../../../app/chat/conversation-rows.ts';

const row = (id: string, kind: ChatLogRow['kind'], text: string, tool?: ChatLogRow['tool']): ChatLogRow => ({
  id,
  kind,
  text,
  version: { epoch: 1, seq: 1 },
  ...(tool === undefined ? {} : { tool }),
});
test('settled pieces retain their objects while the last piece grows', () => {
  const project = new ConversationProjection();
  const rows = [
    row('u', 'user', 'Invented question'),
    row('a', 'assistant-text', 'Invented answer'),
    row('v', 'user', 'Another invented question'),
  ];
  const before = project.project(rows);
  const next = project.project([...rows, row('b', 'assistant-text', 'Another invented answer')]);
  expect(next).toEqual(conversationEntries([...rows, row('b', 'assistant-text', 'Another invented answer')]));
  expect(next[0]).toBe(before[0]);
  expect(next[1]).toBe(before[1]);
});
test('a turn that goes on keeps the entries of the rows it had, words and tool calls alike; a changed one is a new entry', () => {
  const project = new ConversationProjection();
  const rows = [
    row('u', 'user', 'Invented question'),
    row('a', 'assistant-text', 'Invented words'),
    row('c', 'tool-call', '{"path":"invented.ts"}', { id: 'call', name: 'Read' }),
    row('r', 'tool-result', 'Invented result', { id: 'call', name: '' }),
    row('b', 'assistant-text', 'More invented words'),
  ];
  const before = project.project(rows);
  const more = [...rows, row('d', 'assistant-text', 'The newest invented words')];
  const next = project.project(more);
  expect(next).toEqual(conversationEntries(more));
  expect(before.map((entry, index) => next[index] === entry)).toEqual(before.map(() => true));
  // Older rows of the same turn come in front of it: what stood there stays too.
  const older = [row('o', 'assistant-text', 'Older invented words'), ...more.slice(1)];
  const cut = new ConversationProjection();
  const tail = cut.project(more.slice(1));
  expect(cut.project(older).slice(1)).toEqual([...tail]);
  expect(cut.project(older)[1]).toBe(tail[0]!);
  const changed = more.map(each => (each.id === 'a' ? { ...each, text: 'Other invented words' } : each));
  const after = project.project(changed);
  expect(after).toEqual(conversationEntries(changed));
  expect(after[1]).not.toBe(next[1]!);
  expect(after[0]).toBe(next[0]!);
});
test('a tool call nested thousands deep is read like any other, and drawn anew', () => {
  const project = new ConversationProjection();
  const deep = `${'['.repeat(4_000)}${']'.repeat(4_000)}`;
  const rows = [row('u', 'user', 'Invented question'), row('c', 'tool-call', deep, { id: 'call', name: 'Read' })];
  const before = project.project(rows);
  const next = project.project([...rows, row('a', 'assistant-text', 'Invented words')]);
  expect(next).toHaveLength(3);
  expect(next[0]).toBe(before[0]!);
});
test('late results amend settled calls and deleting them removes the result again', () => {
  const project = new ConversationProjection();
  const rows = [
    row('u', 'user', 'Invented question'),
    row('c', 'tool-call', '{}', { id: 'call', name: 'Read' }),
    row('v', 'user', 'Next question'),
  ];
  project.project(rows);
  const late = [...rows, row('r', 'tool-result', 'Invented late result', { id: 'call', name: '' })];
  expect(project.project(late)).toEqual(conversationEntries(late));
  expect(project.project(rows)).toEqual(conversationEntries(rows));
});
test('prepend, body replacement and an empty reset match a fresh projection', () => {
  const project = new ConversationProjection();
  const rows = [row('a', 'assistant-text', 'Invented answer')];
  project.project(rows);
  const older = [row('u', 'user', 'Invented old question'), ...rows];
  expect(project.project(older)).toEqual(conversationEntries(older));
  const full = [older[0]!, { ...older[1]!, text: 'Invented complete words' }];
  expect(project.project(full)).toEqual(conversationEntries(full));
  expect(project.project([])).toEqual([]);
});
