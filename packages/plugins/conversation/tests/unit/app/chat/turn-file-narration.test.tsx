/**
 * A weaker model answers the turn-file pointer with "I'll read the turn file first." The chat does not draw that line — and
 * only that line: the matcher is narrow, and it applies only to the first assistant text right after a pointer.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { queuedMessageInstruction, turnFileInstruction } from '@ferretry/core-mailbox/contract';
import { type Mounted, mount } from '@ferretry/app/testing';
import { transcriptEntriesFromLog } from '../../../../app/chat/chat-refresh.ts';
import { Transcript } from '../../../../app/chat/transcript.tsx';
import { isTurnFileNarration } from '../../../../app/chat/turn-file-narration.ts';

const NOW = Date.UTC(2026, 9, 18, 12, 0, 0);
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

const rows = (log: string) => transcriptEntriesFromLog(log, NOW).map(entry => [entry.kind, entry.text]);

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

describe('the first words after a turn-file pointer', () => {
  const pointer = `[10:00:00] user/message: ${turnFileInstruction(TURN)}`;

  test('are left out when they only say the file is being read', () => {
    const entries = transcriptEntriesFromLog(
      `${pointer}\n[10:00:01] assistant/message: I'll read the turn file first.\n[10:00:02] assistant/message: Fixed.`,
      NOW,
    );
    expect(entries.map(entry => entry.kind)).toEqual(['user', 'assistant']);
    expect(entries[1]?.text).toBe('Fixed.');
  });

  test('are left out when the file read comes first (that read is never a row)', () => {
    const entries = transcriptEntriesFromLog(
      `${pointer}\n[10:00:01] assistant/tool-call: Read({"file_path":"${TURN}"})\n[10:00:01] tool/tool-result: # Task\n[10:00:02] assistant/message: Let me read the task file.\n[10:00:03] assistant/message: Fixed.`,
      NOW,
    );
    expect(entries.map(entry => entry.kind)).toEqual(['user', 'assistant']);
  });

  test('are left out after a queued-message pointer too', () => {
    const entries = transcriptEntriesFromLog(
      `[10:00:00] user/message: ${queuedMessageInstruction(QUEUED)}\n[10:00:01] assistant/message: I will read the task file first.`,
      NOW,
    );
    expect(entries.map(entry => entry.kind)).toEqual(['user']);
  });

  test('stay when they say anything more', () => {
    expect(rows(`${pointer}\n[10:00:01] assistant/message: I'll read the file and then fix the login bug.`)).toEqual([
      ['user', turnFileInstruction(TURN)],
      ['assistant', "I'll read the file and then fix the login bug."],
    ]);
  });

  test('stay when the same line is not right after a pointer', () => {
    const entries = transcriptEntriesFromLog(
      `${pointer}\n[10:00:01] assistant/message: Starting.\n[10:00:02] assistant/message: I'll read the turn file first.`,
      NOW,
    );
    expect(entries.map(entry => entry.kind)).toEqual(['user', 'assistant', 'assistant']);
    const later = transcriptEntriesFromLog(
      `[10:00:00] user/message: fix it\n[10:00:01] assistant/message: I'll read the turn file first.`,
      NOW,
    );
    expect(later.map(entry => entry.kind)).toEqual(['user', 'assistant']);
  });

  test('stay after some other tool call', () => {
    const entries = transcriptEntriesFromLog(
      `${pointer}\n[10:00:01] assistant/tool-call: Bash({"command":"ls"})\n[10:00:02] assistant/message: I'll read the turn file first.`,
      NOW,
    );
    expect(entries.map(entry => entry.kind)).toEqual(['user', 'tool', 'assistant']);
  });

  test('stay after a command that only starts with a read of the pointer file', () => {
    const entries = transcriptEntriesFromLog(
      `${pointer}\n[10:00:01] assistant/tool-call: Bash({"command":"cat ${TURN} && git status"})\n[10:00:02] assistant/message: Let me check the task file now.`,
      NOW,
    );
    expect(entries.map(entry => entry.kind)).toEqual(['user', 'tool', 'assistant']);
  });

  test('stay after a read that also reads another file', () => {
    const entries = transcriptEntriesFromLog(
      `${pointer}\n[10:00:01] assistant/tool-call: Bash({"command":"cat /work/README.md ${TURN}"})\n[10:00:02] assistant/message: I'll read the instructions file.`,
      NOW,
    );
    expect(entries.map(entry => entry.kind)).toEqual(['user', 'tool', 'assistant']);
  });

  test('stay hidden after a plain read of the pointer file run through direnv', () => {
    const entries = transcriptEntriesFromLog(
      `${pointer}\n[10:00:01] assistant/tool-call: Bash({"command":"direnv exec . cat ${TURN}"})\n[10:00:02] assistant/message: I'll read the instructions file.`,
      NOW,
    );
    expect(entries.map(entry => entry.kind)).toEqual(['user']);
  });

  test('stay after a read of some other handoff-shaped file', () => {
    const other = '/home/user/.ferretry/state/sessions/s1/turns/turn-002.md';
    const entries = transcriptEntriesFromLog(
      `${pointer}\n[10:00:01] assistant/tool-call: Read({"file_path":"${other}"})\n[10:00:02] assistant/message: Let me check the task file now.`,
      NOW,
    );
    expect(entries.map(entry => entry.kind)).toEqual(['user', 'tool', 'assistant']);
  });

  test('stay in the next turn, even right after a turn marker', () => {
    const entries = transcriptEntriesFromLog(
      [
        pointer,
        `[10:00:01] assistant/tool-call: Read({"file_path":"${TURN}"})`,
        '[10:00:01] tool/tool-result: # Task',
        '[10:00:02] system/turn: completed',
        '[10:00:03] system/turn: started',
        "[10:00:04] assistant/message: I'll read the instructions file.",
      ].join('\n'),
      NOW,
    );
    // The pointer's own read is never a row, so what is left is the user's pointer and the shown line.
    expect(entries.map(entry => [entry.kind, entry.text])).toEqual([
      ['user', turnFileInstruction(TURN)],
      ['assistant', "I'll read the instructions file."],
    ]);
  });

  test('are not drawn by the chat', async () => {
    const entries = transcriptEntriesFromLog(
      `${pointer}\n[10:00:01] assistant/message: I'll read the turn file first.\n[10:00:02] assistant/message: Fixed the login bug.`,
      NOW,
    );
    mounted = await mount(<Transcript daemonId="daemon-a" entries={entries} sessionId="s1" turnStartedAt={null} />);
    const text = mounted.container.textContent ?? '';
    expect(text).toContain('Fixed the login bug.');
    expect(text).not.toContain('read the turn file');
  });
});
