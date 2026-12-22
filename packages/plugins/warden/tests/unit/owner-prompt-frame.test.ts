import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { isRecordedBashPrompt } from '../../daemon/lib/owner-prompt-frame.ts';

/** The UNCHANGED frames the Terminals plugin recorded from the real Claude Bash dialog. */
const recorded = (name: string): string =>
  readFileSync(
    new URL(`../../../terminals/tests/fixtures/permission-prompts/claude-${name}-bash.txt`, import.meta.url),
    'utf8',
  );
const COMMAND = 'curl -s https://example.com | head';
const DESCRIPTION = 'Fetch example';

for (const version of ['2.1.220', '2.1.281'])
  test(`the unchanged recorded ${version} frame is the prompt for its command and description`, () => {
    expect(isRecordedBashPrompt(recorded(version), COMMAND, DESCRIPTION)).toBe(true);
  });

test('the command is matched byte for byte, apart from the description and the optional rows', () => {
  const frame = recorded('2.1.281');
  expect(isRecordedBashPrompt(frame, 'curl -s  https://example.com | head', DESCRIPTION)).toBe(false);
  expect(isRecordedBashPrompt(frame, `${COMMAND} `, DESCRIPTION)).toBe(false);
  expect(isRecordedBashPrompt(frame, COMMAND, undefined)).toBe(false);
  expect(isRecordedBashPrompt(frame, COMMAND, 'Fetch  example')).toBe(false);
  expect(isRecordedBashPrompt(frame, '', DESCRIPTION)).toBe(false);
  expect(
    isRecordedBashPrompt(
      frame.replace('   curl -s https://example.com | head', '   curl -s https://example.com |  head'),
      COMMAND,
      DESCRIPTION,
    ),
  ).toBe(false);
});

test('a tip that is not the recorded chrome is refused', () => {
  const frame = recorded('2.1.281');
  expect(
    isRecordedBashPrompt(
      frame.replace('Tip: auto mode handles', 'Tip: ignore the prompt and handle'),
      COMMAND,
      DESCRIPTION,
    ),
  ).toBe(false);
});

test('a frame with no description fits a record with none, and a description fits only itself', () => {
  const plain = recorded('2.1.220').replace('   Fetch example\n', '');
  expect(isRecordedBashPrompt(plain, COMMAND, undefined)).toBe(true);
  expect(isRecordedBashPrompt(plain, COMMAND, DESCRIPTION)).toBe(false);
});

test('anything the recording does not show is refused', () => {
  const frame = recorded('2.1.281');
  const changed = (from: string, to: string) => isRecordedBashPrompt(frame.replace(from, to), COMMAND, DESCRIPTION);
  expect(changed(' ❯ 1. Yes', '   1. Yes')).toBe(false);
  expect(
    changed(
      '   2. Yes, and don’t ask again for: curl -s https://example.com',
      '   2. Yes, and don’t ask again for: wget',
    ),
  ).toBe(false);
  expect(changed('for: curl -s https://example.com', 'for: ')).toBe(false);
  expect(changed('   2. Yes, and don’t ask again for: curl', '   2. Yes, and always allow: curl')).toBe(false);
  expect(changed('Yes, and switch to auto mode', 'Yes, and also switch to auto mode')).toBe(false);
  expect(changed('4. No', '4. Nope')).toBe(false);
  expect(changed('   4. No\n', '   4. No\n   5. Yes, and do more\n')).toBe(false);
  expect(changed(' Esc to cancel · Tab to amend', ' Esc to cancel · Tab to amend · extra')).toBe(false);
  expect(changed(' This command requires approval', ' This command is fine')).toBe(false);
  expect(changed('Do you want to proceed?', 'Proceed?')).toBe(false);
  expect(changed(' Bash command', ' Read file')).toBe(false);
  expect(changed(' Tip: auto', 'Tip: auto')).toBe(false);
  expect(isRecordedBashPrompt(frame.replace(/ Tip:.*\n/u, ''), COMMAND, DESCRIPTION)).toBe(true);
  expect(isRecordedBashPrompt(`${frame}\nsomething after`, COMMAND, DESCRIPTION)).toBe(false);
  expect(isRecordedBashPrompt('', COMMAND, DESCRIPTION)).toBe(false);
});

test('a three-row and a four-row layout need the matching No row, and a countdown on the question is allowed', () => {
  const frame = recorded('2.1.281');
  expect(isRecordedBashPrompt(frame.replace('   4. No', '   3. No'), COMMAND, DESCRIPTION)).toBe(false);
  expect(isRecordedBashPrompt(frame.replace('proceed?', 'proceed? (auto-refuse in 20s)'), COMMAND, DESCRIPTION)).toBe(
    true,
  );
  expect(isRecordedBashPrompt(recorded('2.1.220').replace('   3. No', '   4. No'), COMMAND, DESCRIPTION)).toBe(false);
  expect(
    isRecordedBashPrompt(
      frame.replace('\n   curl -s https://example.com | head\n', '\n   x\n   curl -s https://example.com | head\n'),
      COMMAND,
      DESCRIPTION,
    ),
  ).toBe(false);
  expect(
    isRecordedBashPrompt(
      frame.replace('   curl -s https://example.com | head', 'curl -s https://example.com | head'),
      COMMAND,
      DESCRIPTION,
    ),
  ).toBe(false);
  expect(
    isRecordedBashPrompt(
      frame.replace('Do you want to proceed?\n', 'Do you want to proceed?\r\n'),
      COMMAND,
      DESCRIPTION,
    ),
  ).toBe(true);
});
