/**
 * The reader both chat cards stand on (`fy show …`, `fy setting set …`): it finds the command however a ferret wrapped
 * it, hands out its words alone, and finds none where the shell would have run something else than what is written.
 */
import { describe, expect, test } from 'bun:test';
import { fyCommandsOf } from '../../../../app/chat/fy-commands.ts';
import { rowSlotEntry } from '../../../../app/chat/row-slots.tsx';
import type { ToolCall, TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';

const SECRET = 'sk-live-pasted-secret';
const bash = (command: string, more: Partial<ToolCall> = {}): ToolCall => ({
  key: 'k1',
  use: { name: 'Bash', input: { command } },
  ...more,
});
const wordsOf = (script: string): readonly (readonly string[])[] =>
  fyCommandsOf(bash(script), 'fy').map(command => command.words);

const SPEED = 'fy setting set voice.speed slower';
const SPEED_WORDS = ['setting', 'set', 'voice.speed', 'slower'];

describe('fyCommandsOf', () => {
  test.each([
    ['alone', SPEED],
    ['after a cd', `cd /repo && ${SPEED}`],
    ['after the line some ferrets put before every command', `. ~/.claude/hooks/direnv-env.rc && ${SPEED}`],
    ['with stderr joined', `${SPEED} 2>&1`],
    ['into a pipe', `${SPEED} 2>&1 | tail -20`],
    ['with a fallback', `${SPEED} || true`],
    ['through direnv', `direnv exec . ${SPEED}`],
    ['by its path', SPEED.replace('fy', '/usr/local/bin/fy')],
    ['under comment lines', `# the person said "too fast"\n  # one step\n${SPEED}`],
    ['after a comment between two commands', `cd /repo\n# don't ask, one step\n${SPEED}`],
    ['before a comment', `${SPEED} # one step`],
    ['over two lines', 'fy setting set \\\n  voice.speed slower'],
    ['in quotes', 'fy setting set \'voice.speed\' "slower"'],
  ])('finds the command %s', (_how, script) => {
    expect(wordsOf(script)).toEqual([SPEED_WORDS]);
  });

  test('finds each of two commands, under a key of its own', () => {
    const found = fyCommandsOf(bash(`${SPEED} && fy show sign-in claude-work`), 'fy');
    expect(found.map(command => command.words)).toEqual([SPEED_WORDS, ['show', 'sign-in', 'claude-work']]);
    expect(new Set(found.map(command => command.key)).size).toBe(2);
    expect(found.every(command => !command.alone)).toBe(true);
  });

  test('a long value in a here-document with a quoted tag is one word, as the shell hands it over', () => {
    expect(wordsOf('fy setting set a.b "$(cat <<\'EOF\'\nUse $5 plans.\nThen stop.\nEOF\n)"')).toEqual([
      ['setting', 'set', 'a.b', 'Use $5 plans.\nThen stop.'],
    ]);
  });

  test.each([
    ['a variable', 'fy setting set voice.speed $SPEED'],
    ['a variable in quotes', 'fy setting set voice.speed "$SPEED"'],
    ['a substitution', 'fy show sign-in "$(cat name)"'],
    ['a backtick', 'fy show sign-in `cat name`'],
    ['a quote that never closes', "fy show sign-in 'claude"],
    ['a here-document whose body the shell expands', 'fy setting set a.b "$(cat <<EOF\n$(cat key)\nEOF\n)"'],
    ['a file written by the script', `cat > notes.md <<'EOF'\n${SPEED}\nEOF`],
    ['a comment', `ls # then; ${SPEED}`],
    ['a comment line', `ls\n# ${SPEED}`],
    ['words another program prints', `echo ${SPEED}`],
    ['quoted words another program prints', `echo "x; ${SPEED}"`],
    ['another program that runs it', `xargs ${SPEED}`],
    ['a shell inside the shell', `bash -c '${SPEED}'`],
    ['a program whose name only ends alike', 'notfy show sign-in'],
    ['a command that asks for no card', 'fy setting show voice.speed'],
    ['another command of fy', 'fy send tanna "fy show sign-in"'],
    ['a value past the limit', `fy setting set a.b ${'x'.repeat(2_001)}`],
    ['more words than a sentence needs', `fy setting set ${'a.b=on '.repeat(40)}`],
  ])('finds none in %s', (_what, script) => {
    expect(wordsOf(script)).toEqual([]);
  });

  test('reads Codex’s two shells, and no tool that is not one', () => {
    const codex: ToolCall = { key: 'c', use: { name: 'exec_command', input: { cmd: SPEED } } };
    const array: ToolCall = { key: 's', use: { name: 'shell', input: { command: ['bash', '-lc', SPEED] } } };
    const write: ToolCall = { key: 'w', use: { name: 'Write', input: { command: SPEED } } };
    expect([codex, array, write].flatMap(call => fyCommandsOf(call, 'fy')).map(found => found.key)).toEqual([
      'c#0',
      's#0',
    ]);
  });

  test('says how the script stands, and when it was this command’s alone', () => {
    const at = '2026-12-23T23:00:00.000Z';
    expect(fyCommandsOf(bash(SPEED, { ts: at }), 'fy')).toEqual([
      { key: 'k1#0', ts: at, words: SPEED_WORDS, alone: true, state: 'running' },
    ]);
    const state = (result: ToolCall['result'], script = SPEED) =>
      fyCommandsOf(bash(script, { result } as Partial<ToolCall>), 'fy').map(({ alone, state }) => ({ alone, state }));
    expect(state({ text: 'ok' })).toEqual([{ alone: true, state: 'ended' }]);
    expect(state({ text: 'no', isError: true })).toEqual([{ alone: true, state: 'failed' }]);
    expect(state({ text: 'Process exited with code 2' })).toEqual([{ alone: true, state: 'failed' }]);
    expect(state({ text: 'Process exited with code 0' })).toEqual([{ alone: true, state: 'ended' }]);
    expect(state({ text: 'no', isError: true }, `${SPEED}; false`)).toEqual([{ alone: false, state: 'failed' }]);
  });

  test('keeps its key when the log numbers the row anew: the harness’s own id of the call goes first', () => {
    const keys = ['row-1', 'row-9'].map(key => fyCommandsOf(bash(SPEED, { key, callId: 'toolu_1' }), 'fy')[0]?.key);
    expect(keys).toEqual(['toolu_1#0', 'toolu_1#0']);
  });

  test('gives at most eight commands of one script', () => {
    expect(wordsOf(Array.from({ length: 12 }, () => SPEED).join('\n'))).toHaveLength(8);
  });
});

describe('what a row offers a slot', () => {
  const row = (tools: readonly ToolCall[], more: object = {}): TranscriptEntry =>
    ({ id: 'tools:1', kind: 'tool', text: 'ran a tool', tools, ...more }) as unknown as TranscriptEntry;

  test('a mixed script gives the card’s words and nothing else of it: no script, no answer', () => {
    const offered = rowSlotEntry(row([bash(`export KEY=${SECRET}; ${SPEED}`, { result: { text: SECRET } })]));
    expect(offered?.tools).toBeUndefined();
    expect(offered?.fyCommands?.map(command => command.words)).toEqual([SPEED_WORDS]);
    expect(JSON.stringify(offered)).not.toContain(SECRET);
  });

  test('a row that stands for a sent message offers none, nor does a call whose use is unknown', () => {
    expect(rowSlotEntry(row([bash(SPEED)], { sent: { to: 'tanna' } }))?.fyCommands).toBeUndefined();
    expect(rowSlotEntry(row([bash(SPEED, { orphanResult: true })]))?.fyCommands).toBeUndefined();
  });
});
