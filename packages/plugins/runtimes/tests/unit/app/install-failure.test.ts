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

const REACH = 'Check its internet connection, or whether a firewall or proxy blocks that address, then try again.';

test('a blocked download says what a person can do, and keeps the code at the end', () => {
  expect(
    installFailureSentence(
      'Google Antigravity',
      failed('failed', 'getaddrinfo EAI_AGAIN storage.googleapis.com'),
      true,
    ),
  ).toBe(
    `Google Antigravity could not be installed: this computer could not reach storage.googleapis.com. ${REACH} (EAI_AGAIN)`,
  );
  // A refused connection names the address the system gave.
  expect(installFailureSentence('Kiro', failed('failed', 'connect ECONNREFUSED 203.0.113.7:443'), true)).toBe(
    `Kiro could not be installed: this computer could not reach 203.0.113.7:443. ${REACH} (ECONNREFUSED)`,
  );
});

test('with no address in the reason it says "the download server"; each code alone is taken in', () => {
  for (const code of [
    'EAI_AGAIN',
    'ENOTFOUND',
    'ECONNREFUSED',
    'ECONNRESET',
    'ETIMEDOUT',
    'ENETUNREACH',
    'EHOSTUNREACH',
  ])
    expect(installFailureSentence('Kiro', failed('failed', code), true)).toBe(
      `Kiro could not be installed: this computer could not reach the download server. ${REACH} (${code})`,
    );
});

test('the forms Bun’s fetch really throws (read on Bun 1.4.4) are taken in too', () => {
  const refused = 'ECONNREFUSED: Unable to connect. Is the computer able to access the url?';
  const dropped =
    'ECONNRESET: The socket connection was closed unexpectedly. For more information, pass `verbose: true` in the second argument to fetch()';
  expect(installFailureSentence('Kiro', failed('failed', refused), true)).toBe(
    `Kiro could not be installed: this computer could not reach the download server. ${REACH} (ECONNREFUSED)`,
  );
  expect(installFailureSentence('Kiro', failed('failed', dropped), true)).toBe(
    `Kiro could not be installed: this computer could not reach the download server. ${REACH} (ECONNRESET)`,
  );
  expect(
    installFailureSentence('Kiro', failed('failed', 'getaddrinfo ESERVFAIL storage.googleapis.com'), true),
  ).toContain('could not reach storage.googleapis.com.');
});

test('a plan that is run by hand keeps its "To do it yourself" line after the new words', () => {
  expect(installFailureSentence('Kiro', failed('failed', 'getaddrinfo ENOTFOUND registry.npmjs.org'), false)).toBe(
    `Kiro could not be installed: this computer could not reach registry.npmjs.org. ${REACH} (ENOTFOUND) To do it yourself, run: install Kiro yourself`,
  );
});

test('every other reason stays word for word, a longer text that only contains a code too', () => {
  for (const reason of [
    'npm error code ENOTFOUND\nnpm error network request to https://registry.npmjs.org failed',
    'request to https://registry.npmjs.org/kiro failed, reason: getaddrinfo ENOTFOUND registry.npmjs.org',
    'The download stopped half way.',
    'EACCES',
    'getaddrinfo EAI_AGAIN storage.googleapis.com and more',
  ])
    expect(installFailureSentence('Kiro', failed('failed', reason), true)).toBe(
      `Kiro could not be installed: ${reason}`,
    );
});

test('the reasons exactly as the daemon sends them (its own "<tool> could not be installed: " in front) get the new words too', () => {
  const tail = 'Check its internet connection, or whether a firewall or proxy blocks that address, then try again.';
  expect(
    installFailureSentence(
      'Google Antigravity',
      failed('failed', 'Google Antigravity could not be installed: getaddrinfo EAI_AGAIN storage.googleapis.com'),
      true,
    ),
  ).toBe(
    `Google Antigravity could not be installed: this computer could not reach storage.googleapis.com. ${tail} (EAI_AGAIN)`,
  );
  expect(
    installFailureSentence(
      'Google Antigravity',
      failed(
        'failed',
        'Google Antigravity could not be installed: ECONNREFUSED: Unable to connect. Is the computer able to access the url?',
      ),
      true,
    ),
  ).toBe(
    `Google Antigravity could not be installed: this computer could not reach the download server. ${tail} (ECONNREFUSED)`,
  );
});

test('wrapped or not, every other reason stays word for word', () => {
  for (const reason of [
    'Kiro could not be installed: The download stopped half way.',
    'Kiro could not be installed: getaddrinfo EAI_AGAIN storage.googleapis.com and more',
    'Kiro could not be installed: npm error code ENOTFOUND\nnpm error network request failed',
  ])
    expect(installFailureSentence('Kiro', failed('failed', reason), true)).toBe(reason);
});
