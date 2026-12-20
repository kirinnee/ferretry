import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { instantFromEpochMs } from '@ferretry/std';
import { decodeMessages, messageEntries, sessionInfo } from '../../daemon/lib/messages.ts';

/**
 * `messages.jsonl` and `session.json` of a REAL kiro-cli 3.11.1 session (a Google host sign-in, a private KIRO_HOME), read
 * 2026-12-17: "reply with ok", then a prompt whose shell tool call the owner denied. The work folder's path was replaced by a
 * fake, the system prompt and context note were left out and the reasoning signature was redacted; every other field is as written.
 */
const MESSAGES = readFileSync(new URL('../fixtures/session/messages.jsonl', import.meta.url), 'utf8');
const SESSION = readFileSync(new URL('../fixtures/session/session.json', import.meta.url), 'utf8');
const at = (iso: string) => instantFromEpochMs(Date.parse(iso));

test('the reply Kiro said, the prompt that asked for it and the tool it ran are the entries, in the order they were written', () => {
  const entries = messageEntries(decodeMessages(MESSAGES));
  expect(entries.map(entry => [entry.role, entry.text])).toEqual([
    ['user', 'reply with ok'],
    ['assistant', 'Ok'],
    ['user', 'line one\nrun the shell command: touch /home/demo/work1/kcap/touched'],
    ['tool', 'Run Command: touch /home/demo/work1/kcap/touched'],
    ['tool', 'Output:\nThe user rejected this tool call.\n\nExit Code: -1'],
    [
      'assistant',
      "The command was rejected, so the file `/home/demo/work1/kcap/touched` was not created. Let me know if you'd like me to try a different approach, such as creating the `kcap` directory first.",
    ],
  ]);
  expect(entries[1]).toEqual({
    id: 'f3477484-4157-4e1c-abb1-6154a86f272e-say',
    at: at('2026-12-17T08:20:29.955Z'),
    role: 'assistant',
    text: 'Ok',
  });
});

test('a tool call and its result carry the call id so a reader can match them, exactly', () => {
  const [call, result] = messageEntries(decodeMessages(MESSAGES)).filter(entry => entry.role === 'tool');
  expect(call?.tools).toEqual({ calls: ['call_ac374e2ecf575749'] });
  expect(result?.tools).toEqual({ results: ['call_ac374e2ecf575749'] });
});

test('the model’s private reasoning, system notes, metadata and turn bookkeeping are never entries', () => {
  const kinds = new Set(decodeMessages(MESSAGES).map(record => record.payload.type));
  for (const hidden of ['agent_note', 'session_start', 'session_metadata', 'usage_summary', 'turn_start', 'turn_end'])
    expect(kinds.has(hidden)).toBe(true);
  const text = JSON.stringify(messageEntries(decodeMessages(MESSAGES)));
  expect(text).not.toContain('Simple, safe');
  expect(text).not.toContain('reasoningSignature');
  expect(text).not.toContain('session_context');
});

test('a torn last line, a blank line, bad JSON and a record of another shape are skipped, never thrown on', () => {
  const good = MESSAGES.split('\n')[1] as string;
  const text = [
    '',
    'not json',
    '{"id":1}',
    '[]',
    good,
    '{"id":"x","timestamp":"2026-12-17T08:20:28.707Z","payload":{"type":"user"',
  ].join('\n');
  expect(messageEntries(decodeMessages(text)).map(entry => entry.text)).toEqual(['reply with ok']);
});

test('records with missing or odd fields never become entries or crash the reader', () => {
  const stamp = '2026-12-17T08:20:28.707Z';
  const line = (id: string, payload: object, timestamp: string = stamp) => JSON.stringify({ id, timestamp, payload });
  const text = [
    line('u1', { type: 'user', content: 7 }),
    line('u2', { type: 'user', content: 'late' }, 'not a time'),
    line('a1', { type: 'assistant', content: 'no operation' }),
    line('a2', { type: 'assistant', operationType: 'Say', content: 3 }),
    line('c1', { type: 'tool_call', toolCallId: 'k1' }),
    line('c2', { type: 'tool_call', toolCallId: 'k2', title: 'Read', args: { path: 4 } }),
    line('c3', { type: 'tool_call', toolCallId: 'k3', title: 'Read', args: { command: 'ls' } }),
    line('r1', { type: 'tool_result', toolCallId: 'k1', content: 5 }),
    line('r2', { type: 'tool_result', toolCallId: 'k2', content: 'done' }),
    line('r3', { type: 'tool_result', toolCallId: 'k3', title: 'Read file', content: '' }),
  ].join('\n');
  expect(messageEntries(decodeMessages(text)).map(entry => [entry.id, entry.role, entry.text])).toEqual([
    ['c1', 'tool', 'Tool call'],
    ['c2', 'tool', 'Read'],
    ['c3', 'tool', 'Read: ls'],
    ['r2', 'tool', 'done'],
    ['r3', 'tool', 'Read file'],
  ]);
});

test('the session file names the conversation: id, title, work folders and when it last changed', () => {
  expect(sessionInfo(SESSION)).toEqual({
    id: 'sess_4ea5c042-addd-4581-a6b1-6e63bc6c953c',
    title: 'Reply With OK',
    workspaces: ['/home/demo/work1'],
    createdAt: Date.parse('2026-12-17T08:20:15.876Z'),
    updatedAt: Date.parse('2026-12-17T08:24:55.312Z'),
  });
  // A file without a (readable) creation time is dated by its last change.
  for (const created of ['', ',"createdAt":"never"'])
    expect(sessionInfo(`{"id":"sess_1","lastModifiedAt":"2026-12-17T08:21:45.524Z"${created}}`)).toEqual({
      id: 'sess_1',
      workspaces: [],
      createdAt: Date.parse('2026-12-17T08:21:45.524Z'),
      updatedAt: Date.parse('2026-12-17T08:21:45.524Z'),
    });
  for (const bad of ['', 'nope', '[]', '{"id":"x"}', '{"id":"has space","lastModifiedAt":"2026-12-17T08:21:45Z"}'])
    expect(sessionInfo(bad)).toBeUndefined();
  expect(sessionInfo('{"id":"sess_1","lastModifiedAt":"never"}')).toBeUndefined();
});
