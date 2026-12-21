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
