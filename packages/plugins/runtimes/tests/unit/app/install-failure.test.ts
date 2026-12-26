import { expect, test } from 'bun:test';
import { installFailureSentence } from '../../../app/features/import-kit/install-failure.ts';

const failed = (cause: 'failed' | 'not-found-after-install', reason: string) =>
  ({ harness: 'kiro', outcome: 'failed', cause, reason, manualCommand: 'install Kiro yourself', output: [] }) as const;
const count = (text: string, part: string): number => text.split(part).length - 1;

test('a tool that was installed but not found says so once, with what to do, and never "could not be installed"', () => {
  const reason =
    "Kiro was installed, but this machine still cannot find it. Press Retry; if it still cannot find it, put the tool's folder on this machine's PATH.";
  const sentence = installFailureSentence('Kiro', failed('not-found-after-install', reason), true);
  expect(sentence).toBe(reason);
  expect(sentence).not.toContain('could not be installed');
  expect(count(sentence, 'Kiro')).toBe(1);
  // Not pinned either: running the same install by hand again is not the way out.
  expect(installFailureSentence('Kiro', failed('not-found-after-install', reason), false)).toBe(reason);
});

test('a manager reason with no tool name is attached to the tool without calling it not installed', () => {
  const sentence = installFailureSentence(
    'Claude Code',
    failed('not-found-after-install', 'npm finished, but not found.'),
    false,
  );
  expect(sentence).toBe('Claude Code: npm finished, but not found.');
});

test('a real failure says why once, whether the daemon already named the tool or not', () => {
  expect(
    installFailureSentence('Kiro', failed('failed', 'Kiro could not be installed: The download did not match.'), true),
  ).toBe('Kiro could not be installed: The download did not match.');
  expect(installFailureSentence('Kiro', failed('failed', 'The download did not match.'), true)).toBe(
    'Kiro could not be installed: The download did not match.',
  );
  const codex = installFailureSentence(
    'Codex',
    failed('failed', 'Codex 1.2 could not be installed. Install it yourself.'),
    true,
  );
  expect(count(codex, 'could not be installed')).toBe(1);
});

test('a failure of a runnable plan still offers the command to run by hand', () => {
  expect(installFailureSentence('Kiro', failed('failed', 'It needs admin rights.'), false)).toBe(
    'Kiro could not be installed: It needs admin rights. To do it yourself, run: install Kiro yourself',
  );
});
