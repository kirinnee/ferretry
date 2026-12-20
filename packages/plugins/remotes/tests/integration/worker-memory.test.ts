import { expect, spyOn, test } from 'bun:test';
import { runWorker } from '../../agent/main.ts';
import { EXIT_FINAL } from '../../agent/install.ts';

test('foreground worker refuses before reading an identity when crash-dump protection cannot be confirmed', async () => {
  const lines: string[] = [];
  const output = spyOn(console, 'error').mockImplementation(line => {
    lines.push(String(line));
  });
  const reason = 'Crash dumps could not be confirmed off, so the sign-in was refused.';
  try {
    expect(
      await runWorker(['run', '--offer', 'browser,proxy'], { HOME: '/not-a-real-worker-home' }, () => reason),
    ).toBe(EXIT_FINAL);
    expect(lines).toEqual([reason]);
  } finally {
    output.mockRestore();
  }
});
