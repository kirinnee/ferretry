/**
 * A weaker model answers the turn-file pointer with "I'll read the turn file first." The chat does not draw that line — and
 * only that line: the matcher is narrow, and it applies only to the first assistant text right after a pointer.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { queuedMessageInstruction, turnFileInstruction } from '@ferretry/core-mailbox/contract';
import { type Mounted, mount } from '@ferretry/app/testing';
import { conversationEntries, type ChatLogRow } from '../../../../app/chat/conversation-rows.ts';
import { logRow } from '../../../support/chat-log-rows.ts';
import { Transcript } from '../../../../app/chat/transcript.tsx';
import { isTurnFileNarration } from '../../../../app/chat/turn-file-narration.ts';

const TURN = '/home/user/.ferretry/state/sessions/s1/turns/turn-001.md';
const QUEUED = '/home/user/.ferretry/state/sessions/s1/channel/queued-send-1.md';

describe('isTurnFileNarration', () => {
  test.each([
    "I'll read the turn file first.",
    "I'll read the task file first.",
    'Let me read the turn file.',
    "First, I'll open the instructions file.",
    'I will check the task file now',
    'Let me look at the turn file first!',
    'I’ll read the turn file first…',
  ])('hides %p', text => {
    expect(isTurnFileNarration(text)).toBe(true);
  });

  test.each([
    "I'll read the file and then fix the login bug.",
    'The turn file says to fix X; starting now.',
    "I'll read the turn file and then fix the login bug.",
    "I'll read the file first.",
    "I'll read the config file first.",
    'Done. The login bug is fixed.',
    'Reading the turn file first, then I will update every test in the plugin folder carefully.',
    '',
  ])('shows %p', text => {
    expect(isTurnFileNarration(text)).toBe(false);
  });
});

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});
const pointer = logRow(1, 'user', turnFileInstruction(TURN));
const assistant = (seq: number, text: string) => logRow(seq, 'assistant-text', text);
const call = (name: string, input: unknown) =>
  logRow(2, 'tool-call', JSON.stringify(input), { tool: { name, id: 'read' } });
const result = logRow(3, 'tool-result', '# Task', { tool: { name: '', id: 'read' } });
const rows = (...after: ChatLogRow[]) => conversationEntries([pointer, ...after]);

describe('the first words after a turn-file pointer', () => {
  test('only the opening narration is left out', () => {
    const entries = rows(assistant(2, "I'll read the turn file first."), assistant(3, 'Fixed.'));
    expect(entries.map(entry => entry.kind)).toEqual(['user', 'assistant']);
    expect(entries[1]?.text).toBe('Fixed.');
  });
  test('the pointer read and its narration are left out, retaining the answer', () => {
    const entries = rows(
      call('Read', { file_path: TURN }),
      result,
      assistant(4, 'Let me read the task file.'),
      assistant(5, 'Fixed.'),
    );
    expect(entries.map(entry => entry.kind)).toEqual(['user', 'assistant']);
    expect(entries[1]?.text).toBe('Fixed.');
  });
  test('a queued-message pointer follows the same rule', () => {
    const entries = conversationEntries([
      logRow(1, 'user', queuedMessageInstruction(QUEUED)),
      assistant(2, 'I will read the task file first.'),
    ]);
    expect(entries.map(entry => entry.kind)).toEqual(['user']);
  });
  test('words that say more, or narration after the opening answer, stay', () => {
    expect(rows(assistant(2, "I'll read the file and then fix the login bug.")).map(entry => entry.text)).toEqual([
      turnFileInstruction(TURN),
      "I'll read the file and then fix the login bug.",
    ]);
    expect(
      rows(assistant(2, 'Starting.'), assistant(3, "I'll read the turn file first.")).map(entry => entry.kind),
    ).toEqual(['user', 'assistant', 'assistant']);
    expect(
      conversationEntries([logRow(1, 'user', 'fix it'), assistant(2, "I'll read the turn file first.")]).map(
        entry => entry.kind,
      ),
    ).toEqual(['user', 'assistant']);
  });
  test.each([
    ['Bash', { command: 'ls' }],
    ['Bash', { command: `cat ${TURN} && git status` }],
    ['Bash', { command: `cat /work/README.md ${TURN}` }],
    ['Read', { file_path: '/home/user/.ferretry/state/sessions/s1/turns/turn-002.md' }],
  ])('a different operation stays visible (%s)', (name, input) => {
    expect(rows(call(name, input), assistant(3, "I'll read the instructions file.")).map(entry => entry.kind)).toEqual([
      'user',
      'tool',
      'assistant',
    ]);
  });
  test('a plain pointer-file read through direnv and its narration stay hidden', () => {
    expect(
      rows(
        call('Bash', { command: `direnv exec . cat ${TURN}` }),
        assistant(3, "I'll read the instructions file."),
      ).map(entry => entry.kind),
    ).toEqual(['user']);
  });
  test('the next turn does not inherit the pointer narration rule', () => {
    const entries = rows(
      call('Read', { file_path: TURN }),
      result,
      logRow(4, 'turn', 'completed'),
      logRow(5, 'turn', 'started'),
      assistant(6, "I'll read the instructions file."),
    );
    expect(entries.map(entry => [entry.kind, entry.text])).toEqual([
      ['user', turnFileInstruction(TURN)],
      ['assistant', "I'll read the instructions file."],
    ]);
  });
  test('the chat draws the answer and not the opening narration', async () => {
    mounted = await mount(
      <Transcript
        daemonId="daemon-a"
        sessionId="s1"
        entries={rows(assistant(2, "I'll read the turn file first."), assistant(3, 'Fixed the login bug.'))}
      />,
    );
    expect(mounted.container.textContent).toContain('Fixed the login bug.');
    expect(mounted.container.textContent).not.toContain('read the turn file');
  });
});
